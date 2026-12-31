#include "net.h"

#include <stdlib.h>
#include <string.h>

#include "cJSON.h"
#include "esp_check.h"
#include "esp_crt_bundle.h"
#include "esp_event.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/event_groups.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"

#define POLL_MS 3000
#define RETRY_MS 10000
#define REGISTER_RETRY_MS 60000
#define OFFLINE_AFTER_MS 120000
#define JOIN_MS 20000
// After a press the next card follows within moments, so wait for it instead of asking again.
#define PATH_FRAME "/v1/frame"
#define PATH_FRAME_SOON PATH_FRAME "?wait=5"

#define BIT_IP BIT0
#define BIT_FAILED BIT1

typedef struct {
  char kind[8];
  char card[200];
  int index;
} answer_t;

static const char *TAG = "net";
static QueueHandle_t events, answers;
static EventGroupHandle_t bits;
static SemaphoreHandle_t lock;
static net_state_t state = NET_SETUP;
static picture_t current;
static bool joining;

// Only the net task touches these.
static char token[80];
static char etag[64];
static struct {
  char card[200], etag[64];
  int frames, focus;
  size_t len;
  uint8_t body[MAX_FRAMES * PANEL_BYTES + 1];
} reply;

static void set_state(net_state_t next) {
  if (state == next) return;
  state = next;
  int event = EVENT_NET;
  xQueueSend(events, &event, 0);
}

net_state_t net_state(void) { return state; }

void net_picture(picture_t *out) {
  xSemaphoreTake(lock, portMAX_DELAY);
  *out = current;
  xSemaphoreGive(lock);
}

void net_answer(const char *kind, const char *card, int index) {
  answer_t answer = {.index = index};
  strlcpy(answer.kind, kind, sizeof answer.kind);
  strlcpy(answer.card, card, sizeof answer.card);
  xQueueSend(answers, &answer, 0);
}

static void on_wifi(void *arg, esp_event_base_t base, int32_t id, void *data) {
  if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
    xEventGroupSetBits(bits, BIT_IP);
  } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
    xEventGroupClearBits(bits, BIT_IP);
    xEventGroupSetBits(bits, BIT_FAILED);
  }
}

static bool has_network(void) {
  wifi_config_t config;
  return esp_wifi_get_config(WIFI_IF_STA, &config) == ESP_OK && config.sta.ssid[0];
}

bool net_join(const char *ssid, const char *password) {
  wifi_config_t before, config = {0};
  esp_wifi_get_config(WIFI_IF_STA, &before);
  size_t ssid_len = strlen(ssid), password_len = strlen(password);
  if (!ssid_len || ssid_len > sizeof config.sta.ssid || password_len > sizeof config.sta.password) return false;
  memcpy(config.sta.ssid, ssid, ssid_len);
  memcpy(config.sta.password, password, password_len);
  joining = true;
  esp_wifi_disconnect();
  vTaskDelay(pdMS_TO_TICKS(300));  // lets the event of the old connection pass
  esp_wifi_set_config(WIFI_IF_STA, &config);
  int64_t end = esp_timer_get_time() + JOIN_MS * 1000LL;
  bool ok = false;
  while (!ok && esp_timer_get_time() < end) {
    xEventGroupClearBits(bits, BIT_IP | BIT_FAILED);
    esp_wifi_connect();
    ok = xEventGroupWaitBits(bits, BIT_IP | BIT_FAILED, pdFALSE, pdFALSE, pdMS_TO_TICKS(JOIN_MS)) & BIT_IP;
    if (!ok) vTaskDelay(pdMS_TO_TICKS(500));
  }
  // A typo must not cost a device the network it already had.
  if (!ok) esp_wifi_set_config(WIFI_IF_STA, &before);
  joining = false;
  return ok;
}

static void save_token(void) {
  nvs_handle_t nvs;
  if (nvs_open("desk", NVS_READWRITE, &nvs) != ESP_OK) return;
  if (token[0]) nvs_set_str(nvs, "token", token);
  else nvs_erase_key(nvs, "token");
  nvs_commit(nvs);
  nvs_close(nvs);
}

static void load_token(void) {
  nvs_handle_t nvs;
  if (nvs_open("desk", NVS_READONLY, &nvs) != ESP_OK) return;
  size_t len = sizeof token;
  if (nvs_get_str(nvs, "token", token, &len) != ESP_OK) token[0] = 0;
  nvs_close(nvs);
}

static esp_err_t on_http(esp_http_client_event_t *event) {
  if (event->event_id == HTTP_EVENT_ON_HEADER) {
    if (!strcasecmp(event->header_key, "x-card")) strlcpy(reply.card, event->header_value, sizeof reply.card);
    else if (!strcasecmp(event->header_key, "etag")) strlcpy(reply.etag, event->header_value, sizeof reply.etag);
    else if (!strcasecmp(event->header_key, "x-frames")) reply.frames = atoi(event->header_value);
    else if (!strcasecmp(event->header_key, "x-focus")) reply.focus = atoi(event->header_value);
  } else if (event->event_id == HTTP_EVENT_ON_DATA) {
    // One byte is spare, so an answer that is too long is noticed.
    size_t room = sizeof reply.body - reply.len;
    size_t take = event->data_len < room ? event->data_len : room;
    memcpy(reply.body + reply.len, event->data, take);
    reply.len += take;
  }
  return ESP_OK;
}

// Returns the status, or 0 if the server cannot be reached.
static int call(esp_http_client_handle_t http, const char *path, const char *json) {
  char url[160], bearer[96];
  snprintf(url, sizeof url, "%s%s", CONFIG_DESK_SERVER_URL, path);
  memset(&reply, 0, sizeof reply);
  esp_http_client_set_url(http, url);
  esp_http_client_set_method(http, json ? HTTP_METHOD_POST : HTTP_METHOD_GET);
  esp_http_client_set_post_field(http, json, json ? strlen(json) : 0);
  if (json) esp_http_client_set_header(http, "Content-Type", "application/json");
  else esp_http_client_delete_header(http, "Content-Type");
  snprintf(bearer, sizeof bearer, "Bearer %s", token);
  if (token[0]) esp_http_client_set_header(http, "Authorization", bearer);
  else esp_http_client_delete_header(http, "Authorization");
  if (!json && etag[0]) esp_http_client_set_header(http, "If-None-Match", etag);
  else esp_http_client_delete_header(http, "If-None-Match");
  esp_err_t err = esp_http_client_perform(http);
  if (err != ESP_OK) {
    ESP_LOGW(TAG, "%s: %s", path, esp_err_to_name(err));
    // The client reports a 401 without a login method as an error, but it is an answer like any other.
    bool refused = err == ESP_ERR_NOT_SUPPORTED && esp_http_client_get_status_code(http) == 401;
    esp_http_client_close(http);
    return refused ? 401 : 0;
  }
  return esp_http_client_get_status_code(http);
}

static bool register_device(esp_http_client_handle_t http) {
  char json[48];
  snprintf(json, sizeof json, "{\"width\":%d,\"height\":%d}", PANEL_WIDTH, PANEL_HEIGHT);
  int status = call(http, "/v1/devices", json);
  if (status != 201) {
    ESP_LOGW(TAG, "registering failed: %d", status);
    return false;
  }
  reply.body[reply.len < sizeof reply.body ? reply.len : sizeof reply.body - 1] = 0;
  cJSON *data = cJSON_Parse((char *)reply.body);
  const char *value = cJSON_GetStringValue(cJSON_GetObjectItem(data, "token"));
  bool ok = value && strlen(value) < sizeof token;
  if (ok) {
    strlcpy(token, value, sizeof token);
    save_token();
    ESP_LOGI(TAG, "registered, waiting to be paired");
  }
  cJSON_Delete(data);
  return ok;
}

static void take_picture(void) {
  if (reply.frames < 1 || reply.frames > MAX_FRAMES || reply.len != reply.frames * PANEL_BYTES) {
    ESP_LOGW(TAG, "picture has a wrong size: %d, %u bytes", reply.frames, (unsigned)reply.len);
    return;
  }
  xSemaphoreTake(lock, portMAX_DELAY);
  strlcpy(current.card, reply.card, sizeof current.card);
  current.frames = reply.frames;
  current.focus = reply.focus >= 0 && reply.focus < reply.frames ? reply.focus : 0;
  memcpy(current.pixels, reply.body, reply.len);
  current.version++;
  xSemaphoreGive(lock);
  strlcpy(etag, reply.etag, sizeof etag);
  ESP_LOGI(TAG, "new picture, %d choices", reply.frames);
  int event = EVENT_NET;
  xQueueSend(events, &event, 0);
}

static void send_answer(esp_http_client_handle_t http, const answer_t *answer) {
  char json[280];
  if (!strcmp(answer->kind, "choice"))
    snprintf(json, sizeof json, "{\"kind\":\"choice\",\"card\":\"%s\",\"index\":%d}", answer->card, answer->index);
  else
    snprintf(json, sizeof json, "{\"kind\":\"%s\"}", answer->kind);
  int status = call(http, "/v1/input", json);
  ESP_LOGI(TAG, "answer %s: %d", answer->kind, status);
  // Not taken: fetch the picture again, which also lets the person press again.
  if (status != 204) etag[0] = 0;
}

static void run(void *arg) {
  esp_http_client_config_t config = {
      .url = CONFIG_DESK_SERVER_URL,
      .event_handler = on_http,
      .crt_bundle_attach = esp_crt_bundle_attach,
      .timeout_ms = 10000,
      .keep_alive_enable = true,
  };
  esp_http_client_handle_t http = esp_http_client_init(&config);
  int64_t last_ok = esp_timer_get_time();
  int wait_ms = 0;
  for (;;) {
    answer_t answer;
    bool pressed = xQueueReceive(answers, &answer, pdMS_TO_TICKS(wait_ms));
    wait_ms = POLL_MS;
    if (state == NET_SETUP && !has_network()) continue;
    if (joining) {
      wait_ms = 500;
      last_ok = esp_timer_get_time();
      continue;
    }
    int status = 0;
    if (!(xEventGroupGetBits(bits) & BIT_IP)) {
      esp_wifi_connect();
      xEventGroupWaitBits(bits, BIT_IP, pdFALSE, pdFALSE, pdMS_TO_TICKS(RETRY_MS));
    }
    if (xEventGroupGetBits(bits) & BIT_IP) {
      if (!token[0] && !register_device(http)) {
        wait_ms = REGISTER_RETRY_MS;
      } else {
        if (pressed) send_answer(http, &answer);
        status = call(http, pressed ? PATH_FRAME_SOON : PATH_FRAME, NULL);
      }
    }
    if (status == 200) take_picture();
    if (status == 401) {
      // Removed by the app or never paired in time: start over with a fresh code.
      token[0] = etag[0] = 0;
      save_token();
      wait_ms = 0;
    }
    if (status == 200 || status == 204 || status == 304) {
      last_ok = esp_timer_get_time();
      set_state(NET_ONLINE);
    } else if (esp_timer_get_time() - last_ok > OFFLINE_AFTER_MS * 1000LL) {
      set_state(NET_OFFLINE);
    } else if (state == NET_SETUP) {
      set_state(NET_CONNECTING);
    }
  }
}

void net_start(QueueHandle_t to) {
  events = to;
  answers = xQueueCreate(4, sizeof(answer_t));
  bits = xEventGroupCreate();
  lock = xSemaphoreCreateMutex();
  load_token();
  ESP_ERROR_CHECK(esp_netif_init());
  ESP_ERROR_CHECK(esp_event_loop_create_default());
  esp_netif_create_default_wifi_sta();
  wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
  ESP_ERROR_CHECK(esp_wifi_init(&init));
  ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi, NULL));
  ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi, NULL));
  ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
  ESP_ERROR_CHECK(esp_wifi_start());
  if (has_network()) state = NET_CONNECTING;
  xTaskCreate(run, "net", 8192, NULL, 5, NULL);
}
