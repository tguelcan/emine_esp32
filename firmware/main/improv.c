#include "improv.h"

#include <stdint.h>
#include <string.h>

#include "driver/uart.h"
#include "driver/uart_vfs.h"
#include "esp_app_desc.h"
#include "esp_check.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "net.h"

#define PORT UART_NUM_0
#define HEADER "IMPROV\x01"
#define HEADER_LEN 7

enum { TYPE_STATE = 1, TYPE_ERROR, TYPE_COMMAND, TYPE_RESULT };
enum { STATE_READY = 2, STATE_JOINING, STATE_JOINED };
enum { ERROR_NONE = 0, ERROR_INVALID, ERROR_UNKNOWN_COMMAND, ERROR_JOIN };
enum { COMMAND_JOIN = 1, COMMAND_STATE, COMMAND_INFO, COMMAND_SCAN };

static void send(uint8_t type, const uint8_t *data, uint8_t len) {
  uint8_t packet[HEADER_LEN + 2 + 255 + 2];
  memcpy(packet, HEADER, HEADER_LEN);
  packet[HEADER_LEN] = type;
  packet[HEADER_LEN + 1] = len;
  memcpy(packet + HEADER_LEN + 2, data, len);
  size_t end = HEADER_LEN + 2 + len;
  uint8_t sum = 0;
  for (size_t i = 0; i < end; i++) sum += packet[i];
  packet[end] = sum;
  packet[end + 1] = '\n';
  // A line end first, so a log line cannot swallow the start of the packet.
  uart_write_bytes(PORT, "\n", 1);
  uart_write_bytes(PORT, packet, end + 2);
}

static void send_byte(uint8_t type, uint8_t value) { send(type, &value, 1); }

static void send_result(uint8_t command, const char *const *texts, int count) {
  uint8_t data[255];
  size_t len = 2;
  for (int i = 0; i < count; i++) {
    size_t size = strlen(texts[i]);
    if (len + 1 + size > sizeof data) break;
    data[len++] = size;
    memcpy(data + len, texts[i], size);
    len += size;
  }
  data[0] = command;
  data[1] = len - 2;
  send(TYPE_RESULT, data, len);
}

static bool joined(void) {
  wifi_ap_record_t ap;
  return esp_wifi_sta_get_ap_info(&ap) == ESP_OK;
}

static void send_next_page(uint8_t command) {
  const char *next[] = {CONFIG_DESK_NEXT_URL};
  send_result(command, next, next[0][0] ? 1 : 0);
}

static void scan(void) {
  static wifi_ap_record_t found[20];
  uint16_t count = 20;
  if (esp_wifi_scan_start(NULL, true) != ESP_OK || esp_wifi_scan_get_ap_records(&count, found) != ESP_OK) count = 0;
  for (int i = 0; i < count; i++) {
    bool seen = !found[i].ssid[0];
    for (int k = 0; k < i && !seen; k++) seen = !strcmp((char *)found[i].ssid, (char *)found[k].ssid);
    if (seen) continue;
    char strength[8];
    snprintf(strength, sizeof strength, "%d", found[i].rssi);
    const char *network[] = {(char *)found[i].ssid, strength, found[i].authmode == WIFI_AUTH_OPEN ? "NO" : "YES"};
    send_result(COMMAND_SCAN, network, 3);
  }
  send_result(COMMAND_SCAN, NULL, 0);
}

// Reads one text with its length in front. NULL if it does not fit.
static const uint8_t *read_text(const uint8_t *at, const uint8_t *end, char *out, size_t size) {
  if (!at || at >= end || at[0] >= size || at + 1 + at[0] > end) return NULL;
  memcpy(out, at + 1, at[0]);
  out[at[0]] = 0;
  return at + 1 + at[0];
}

static void handle(const uint8_t *data, uint8_t len) {
  if (len < 2 || data[1] != len - 2) return send_byte(TYPE_ERROR, ERROR_INVALID);
  send_byte(TYPE_ERROR, ERROR_NONE);
  switch (data[0]) {
    case COMMAND_JOIN: {
      char ssid[33], password[65];
      const uint8_t *next = read_text(data + 2, data + len, ssid, sizeof ssid);
      if (!read_text(next, data + len, password, sizeof password)) return send_byte(TYPE_ERROR, ERROR_INVALID);
      send_byte(TYPE_STATE, STATE_JOINING);
      bool ok = net_join(ssid, password);
      memset(password, 0, sizeof password);
      if (!ok) {
        send_byte(TYPE_ERROR, ERROR_JOIN);
        send_byte(TYPE_STATE, STATE_READY);
        return;
      }
      send_byte(TYPE_STATE, STATE_JOINED);
      send_next_page(COMMAND_JOIN);
      return;
    }
    case COMMAND_STATE:
      send_byte(TYPE_STATE, joined() ? STATE_JOINED : STATE_READY);
      if (joined()) send_next_page(COMMAND_STATE);
      return;
    case COMMAND_INFO: {
      const esp_app_desc_t *app = esp_app_get_description();
      const char *info[] = {app->project_name, app->version, "ESP32-S3", "Desk card"};
      return send_result(COMMAND_INFO, info, 4);
    }
    case COMMAND_SCAN:
      return scan();
    default:
      send_byte(TYPE_ERROR, ERROR_UNKNOWN_COMMAND);
  }
}

static void run(void *arg) {
  uint8_t packet[HEADER_LEN + 2 + 255 + 1];
  size_t at = 0;
  for (;;) {
    uint8_t byte;
    if (uart_read_bytes(PORT, &byte, 1, portMAX_DELAY) != 1) continue;
    if (at < HEADER_LEN && byte != (uint8_t)HEADER[at]) {
      at = byte == HEADER[0];
      packet[0] = byte;
      continue;
    }
    packet[at++] = byte;
    if (at < HEADER_LEN + 2 || at < HEADER_LEN + 2 + packet[HEADER_LEN + 1] + 1) continue;
    uint8_t sum = 0;
    for (size_t i = 0; i < at - 1; i++) sum += packet[i];
    if (sum != packet[at - 1]) send_byte(TYPE_ERROR, ERROR_INVALID);
    else if (packet[HEADER_LEN] == TYPE_COMMAND) handle(packet + HEADER_LEN + 2, packet[HEADER_LEN + 1]);
    at = 0;
  }
}

void improv_start(void) {
  ESP_ERROR_CHECK(uart_driver_install(PORT, 1024, 1024, 0, NULL, 0));
  uart_vfs_dev_use_driver(PORT);  // log lines and packets then queue up instead of mixing
  xTaskCreate(run, "improv", 5120, NULL, 4, NULL);
}
