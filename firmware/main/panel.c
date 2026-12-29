#include "panel.h"

#include "driver/gpio.h"
#include "esp_check.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

// Pins of the Elecrow CrowPanel 2.13 inch.
#define PIN_POWER 7
#define PIN_CLK 12
#define PIN_DATA 11
#define PIN_CS 14
#define PIN_DC 13
#define PIN_RESET 10
#define PIN_BUSY 9

#define BUSY_TIMEOUT_MS 8000

static const char *TAG = "panel";

static void wait_ms(int ms) { vTaskDelay(pdMS_TO_TICKS(ms) + 1); }

// A frame is 4 KB, so switching the lines directly is fast enough.
static void send(bool is_data, const uint8_t *bytes, size_t len) {
  gpio_set_level(PIN_DC, is_data);
  gpio_set_level(PIN_CS, 0);
  for (size_t i = 0; i < len; i++) {
    for (int bit = 7; bit >= 0; bit--) {
      gpio_set_level(PIN_CLK, 0);
      gpio_set_level(PIN_DATA, bytes[i] >> bit & 1);
      gpio_set_level(PIN_CLK, 1);
    }
  }
  gpio_set_level(PIN_CS, 1);
}

static void command(uint8_t cmd, const uint8_t *data, size_t len) {
  send(false, &cmd, 1);
  if (len) send(true, data, len);
}

#define CMD(cmd, ...)                       \
  do {                                      \
    const uint8_t d[] = {__VA_ARGS__};      \
    command(cmd, d, sizeof d);              \
  } while (0)

// Level of BUSY while the panel works: 1 on board V1.0 (SSD1680), 0 on board V1.2 (JD79661).
static int busy_level = 1;

static bool wait_idle(const char *step) {
  int64_t start = esp_timer_get_time();
  while (gpio_get_level(PIN_BUSY) == busy_level) {
    if (esp_timer_get_time() - start > BUSY_TIMEOUT_MS * 1000LL) {
      ESP_LOGE(TAG, "no answer from the panel during %s", step);
      return false;
    }
    wait_ms(5);
  }
  ESP_LOGI(TAG, "%s: %lld ms", step, (esp_timer_get_time() - start) / 1000);
  return true;
}

static void write_ram(uint8_t cmd, const uint8_t *frame) {
  CMD(0x4E, 0x00);        // first column
  CMD(0x4F, 0xF9, 0x00);  // line counter to the last line
  command(cmd, frame, PANEL_BYTES);
}

void panel_init(void) {
  gpio_config_t out = {
      .pin_bit_mask = 1ULL << PIN_POWER | 1ULL << PIN_DC | 1ULL << PIN_RESET | 1ULL << PIN_CS |
                      1ULL << PIN_CLK | 1ULL << PIN_DATA,
      .mode = GPIO_MODE_OUTPUT,
  };
  ESP_ERROR_CHECK(gpio_config(&out));
  gpio_config_t in = {.pin_bit_mask = 1ULL << PIN_BUSY, .mode = GPIO_MODE_INPUT};
  ESP_ERROR_CHECK(gpio_config(&in));
  gpio_set_level(PIN_RESET, 1);
  gpio_set_level(PIN_CS, 1);
  gpio_set_level(PIN_POWER, 1);
  wait_ms(100);
}

// Quick refresh without flashing: the panel compares with the old picture. A full one now and then clears ghosting.
#define FULL_EVERY 8
static int since_full;

static bool show_v10(const uint8_t *frame, const uint8_t *old) {
  bool fast = old && since_full < FULL_EVERY;
  since_full = fast ? since_full + 1 : 0;
  command(0x12, NULL, 0);  // load the defaults
  wait_ms(10);
  if (!wait_idle("defaults")) return false;

  CMD(0x01, 0xF9, 0x00, 0x00);        // 250 lines
  CMD(0x11, 0x01);                    // columns count up, lines count down: line 0 is on the left
  CMD(0x44, 0x00, 0x0F);              // columns 0 to 15, 8 dots each
  CMD(0x45, 0xF9, 0x00, 0x00, 0x00);  // lines 249 to 0
  CMD(0x3C, fast ? 0x80 : 0x05);      // border: untouched by the quick refresh, else white
  CMD(0x18, 0x80);                    // built-in temperature sensor

  write_ram(0x24, frame);
  write_ram(0x26, fast ? old : frame);
  CMD(0x22, fast ? 0xFF : 0xF7);  // quick or full refresh, then power off
  command(0x20, NULL, 0);
  wait_ms(10);
  if (!wait_idle("refresh")) return false;
  CMD(0x10, 0x01);  // deep sleep, the picture stays
  return true;
}

// Refresh of one group of dots: two phases of 20 frames, `levels` holds the voltage of each.
static void waveform(uint8_t reg, uint8_t levels) {
  uint8_t table[56] = {0x01, levels, 0x14, 0x14, 0x01, 0x00, 0x00, 0x01};
  command(reg, table, sizeof table);
}

static bool show_v12(const uint8_t *frame) {
  CMD(0x00, 0xF7, 0x8A);                    // direction, waveforms from the tables below
  CMD(0x01, 0x03, 0x00, 0x3F, 0x3F, 0x03);  // voltages
  CMD(0x03, 0x00);
  CMD(0x06, 0x27, 0x27, 0x2F);  // booster soft start
  CMD(0x30, 0x0D);              // frame rate
  CMD(0x60, 0x22);
  CMD(0x82, 0x07);
  CMD(0xE3, 0x88);
  CMD(0x41, 0x00);              // built-in temperature sensor
  CMD(0x61, 0x80, 0x00, 0xFA);  // 128 columns, 250 lines
  CMD(0x65, 0x00, 0x00, 0x00);
  CMD(0x50, 0xD7);  // white border

  // Old and new picture are the same, so every dot is flipped and then set. That leaves no ghosts.
  command(0x10, frame, PANEL_BYTES);
  command(0x13, frame, PANEL_BYTES);
  waveform(0x20, 0x00);
  waveform(0x21, 0x60);
  waveform(0x22, 0x20);
  waveform(0x23, 0x10);
  waveform(0x24, 0x90);
  CMD(0x17, 0xA5);  // power up, refresh, power down
  wait_ms(10);
  if (!wait_idle("refresh")) return false;
  CMD(0x07, 0xA5);  // deep sleep, the picture stays
  return true;
}

bool panel_show(const uint8_t *frame, const uint8_t *old) {
  static enum { UNKNOWN, V10, V12 } board;
  // Generous the first time, as the level of an idle panel tells which board this is.
  gpio_set_level(PIN_RESET, 0);
  wait_ms(board ? 10 : 100);
  gpio_set_level(PIN_RESET, 1);
  wait_ms(board ? 10 : 200);
  if (!board) {
    board = gpio_get_level(PIN_BUSY) ? V12 : V10;
    busy_level = board == V12 ? 0 : 1;
    ESP_LOGI(TAG, "board %s", board == V12 ? "V1.2" : "V1.0");
  }
  if (!wait_idle("reset")) return false;
  return board == V12 ? show_v12(frame) : show_v10(frame, old);
}
