// Demo: shows the sample cards on the CrowPanel 2.13 inch. Turning the dial moves through them,
// any other button goes back to the first one. It does not use the network yet.
#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "panel.h"

#define KEY_EXIT 1
#define KEY_MENU 2
#define KEY_DOWN 4
#define KEY_PRESS 5
#define KEY_UP 6

extern const uint8_t frames_start[] asm("_binary_frames_bin_start");
extern const uint8_t frames_end[] asm("_binary_frames_bin_end");

static const int keys[] = {KEY_EXIT, KEY_MENU, KEY_DOWN, KEY_PRESS, KEY_UP};
#define KEY_COUNT (sizeof keys / sizeof keys[0])

// Waits for a new press (buttons pull to 0) and returns its pin.
static int next_key(void) {
  bool armed[KEY_COUNT] = {0};
  int held[KEY_COUNT] = {0};
  for (;;) {
    for (size_t i = 0; i < KEY_COUNT; i++) {
      if (gpio_get_level(keys[i])) {
        armed[i] = true;
        held[i] = 0;
      } else if (armed[i] && ++held[i] == 2) {
        return keys[i];
      }
    }
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}

void app_main(void) {
  uint64_t mask = 0;
  for (size_t i = 0; i < KEY_COUNT; i++) mask |= 1ULL << keys[i];
  gpio_config_t in = {.pin_bit_mask = mask, .mode = GPIO_MODE_INPUT, .pull_up_en = GPIO_PULLUP_ENABLE};
  ESP_ERROR_CHECK(gpio_config(&in));
  panel_init();

  const int count = (frames_end - frames_start) / PANEL_BYTES;
  int frame = 0;
  const uint8_t *shown = NULL;
  for (;;) {
    const uint8_t *picture = frames_start + frame * PANEL_BYTES;
    bool ok = panel_show(picture, shown);
    shown = picture;
    ESP_LOGI("demo", "card %d of %d: %s", frame + 1, count, ok ? "ok" : "failed");
    int before = frame;
    while (frame == before) {
      switch (next_key()) {
        case KEY_DOWN: frame = (frame + 1) % count; break;
        case KEY_UP: frame = (frame + count - 1) % count; break;
        default: frame = 0;
      }
    }
  }
}
