#include "keys.h"

#include "driver/gpio.h"
#include "esp_check.h"
#include "freertos/task.h"

static const int pins[] = {KEY_EXIT, KEY_MENU, KEY_DOWN, KEY_PRESS, KEY_UP};
#define COUNT (sizeof pins / sizeof pins[0])

// Buttons pull to 0. Two equal readings in a row count as a press, holding counts once.
static void read_keys(void *events) {
  bool armed[COUNT] = {0};
  int held[COUNT] = {0};
  for (;;) {
    for (size_t i = 0; i < COUNT; i++) {
      if (gpio_get_level(pins[i])) {
        armed[i] = true;
        held[i] = 0;
      } else if (armed[i] && ++held[i] == 2) {
        armed[i] = false;
        xQueueSend(events, &pins[i], 0);
      }
    }
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}

void keys_start(QueueHandle_t events) {
  uint64_t mask = 0;
  for (size_t i = 0; i < COUNT; i++) mask |= 1ULL << pins[i];
  gpio_config_t in = {.pin_bit_mask = mask, .mode = GPIO_MODE_INPUT, .pull_up_en = GPIO_PULLUP_ENABLE};
  ESP_ERROR_CHECK(gpio_config(&in));
  xTaskCreate(read_keys, "keys", 2560, events, 6, NULL);
}
