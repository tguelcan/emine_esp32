#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "panel.h"

#define MAX_FRAMES 3
#define EVENT_NET 100  // Something about net_state() has changed

typedef enum { NET_SETUP, NET_CONNECTING, NET_ONLINE, NET_OFFLINE } net_state_t;

// What the server wants to show: one picture per choice.
typedef struct {
  char card[200];  // percent-encoded id, sent back with an answer
  int frames;      // 0: nothing yet
  int focus;
  uint32_t version;  // counts up with every new picture
  uint8_t pixels[MAX_FRAMES * PANEL_BYTES];
} picture_t;

void net_start(QueueHandle_t events);
net_state_t net_state(void);
// Copies the current picture.
void net_picture(picture_t *out);
// Answers go out in the background. `index` only counts for "choice".
void net_answer(const char *kind, const char *card, int index);
// Tries a network and keeps it if it works. Blocks up to 20 seconds.
bool net_join(const char *ssid, const char *password);
