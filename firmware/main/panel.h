#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// 2.13 inch e-paper: 250 lines of 16 bytes, 122 dots of each are visible. Bit 1 is white.
#define PANEL_WIDTH 250
#define PANEL_HEIGHT 122
#define PANEL_BYTES (16 * PANEL_WIDTH)

void panel_init(void);
// Shows a frame, then lets the panel sleep. False if it does not answer.
// Pass the picture on the panel as `old` for a quick refresh, NULL for a full one. Board V1.2 always does a full one.
bool panel_show(const uint8_t *frame, const uint8_t *old);
