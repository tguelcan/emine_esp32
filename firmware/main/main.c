// Shows the card the server sends and answers with the dial and two buttons.
#include <string.h>

#include "esp_check.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "improv.h"
#include "keys.h"
#include "net.h"
#include "nvs_flash.h"
#include "panel.h"

extern const uint8_t setup_picture[] asm("_binary_setup_bin_start");
extern const uint8_t offline_picture[] asm("_binary_offline_bin_start");

static const char *TAG = "desk";
static uint8_t shown[PANEL_BYTES];
static bool shown_valid;

static void show(const uint8_t *picture) {
  if (shown_valid && !memcmp(shown, picture, PANEL_BYTES)) return;
  bool ok = panel_show(picture, shown_valid ? shown : NULL);
  memcpy(shown, picture, PANEL_BYTES);
  shown_valid = ok;
  ESP_LOGI(TAG, "picture shown: %s", ok ? "ok" : "failed");
}

void app_main(void) {
  esp_err_t err = nvs_flash_init();
  if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    ESP_ERROR_CHECK(nvs_flash_erase());
    err = nvs_flash_init();
  }
  ESP_ERROR_CHECK(err);

  QueueHandle_t events = xQueueCreate(8, sizeof(int));
  panel_init();
  keys_start(events);
  improv_start();
  net_start(events);

  static picture_t picture;
  int choice = 0;
  bool answered = false;
  for (;;) {
    net_state_t state = net_state();
    // Turning the dial quickly draws only where it ends up.
    if (uxQueueMessagesWaiting(events)) goto next;
    if (state == NET_SETUP) show(setup_picture);
    else if (state == NET_OFFLINE) show(offline_picture);
    else if (picture.frames) show(picture.pixels + choice * PANEL_BYTES);

  next:;
    int event;
    xQueueReceive(events, &event, portMAX_DELAY);
    if (event == EVENT_NET) {
      uint32_t version = picture.version;
      net_picture(&picture);
      if (picture.version != version) {
        choice = picture.focus;
        answered = false;
      }
      continue;
    }
    ESP_LOGI(TAG, "key %d", event);
    if (state != NET_ONLINE || !picture.frames) continue;
    switch (event) {
      case KEY_DOWN:
        if (!answered && choice < picture.frames - 1) choice++;
        break;
      case KEY_UP:
        if (!answered && choice > 0) choice--;
        break;
      case KEY_PRESS:
        // One answer per card. The next picture opens the dial again.
        if (!answered) net_answer("choice", picture.card, choice);
        answered = true;
        break;
      case KEY_MENU: net_answer("menu", "", 0); break;
      case KEY_EXIT: net_answer("exit", "", 0); break;
    }
  }
}
