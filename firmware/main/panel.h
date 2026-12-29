#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// 2.13 inch e-paper: 250 lines of 16 bytes, 122 dots of each are visible. Bit 1 is white.
#define PANEL_BYTES (16 * 250)

void panel_init(void);
// Shows a frame with a full refresh, then lets the panel sleep. False if it does not answer.
bool panel_show(const uint8_t *frame);
