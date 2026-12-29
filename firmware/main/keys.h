#pragma once
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

// The pins of the dial and the two buttons, also used as their names.
enum { KEY_EXIT = 1, KEY_MENU = 2, KEY_DOWN = 4, KEY_PRESS = 5, KEY_UP = 6 };

// Puts every new press into `events` as an int, also while the panel is still drawing.
void keys_start(QueueHandle_t events);
