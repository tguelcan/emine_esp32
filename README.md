# emine_esp32

A quiet e-paper card for your desk. An app sends one card, the device shows it, and a dial and two
buttons send an answer back.

- **The server draws, the device shows.** The device fetches a finished picture. New kinds of cards,
  languages and fonts never need a firmware update.
- **Any app can use it.** An app pairs a device with a six-digit code and sends cards as JSON.
- **Cards are not stored.** The server keeps what a card says in memory only. On disk there are
  devices and their hashed keys.

| Folder | What it is |
| --- | --- |
| [`server`](server) | Pairs devices, draws cards, passes button presses on. Bun, SQLite. |
| [`firmware`](firmware) | Runs on the device. ESP-IDF 5.5, C. |
| [`docs/api.md`](docs/api.md) | The interface between app, server and device. |

## State

Early. The device joins Wi-Fi, pairs, shows cards and sends answers. Updates over Wi-Fi come later.

## Set up a device

Open `/setup` on the server in Chrome or Edge on a computer, connect the device over USB and follow
the steps. The page installs the newest build of `main` and asks for the Wi-Fi
([Improv](https://www.improv-wifi.com/serial/)). The password goes over the cable, never to the server.

“Connect” uses the serial port, which needs a driver for the CH340 USB chip. If the device is missing
from the list, as on most Macs, “Connect without a driver” talks to the chip directly over WebUSB.

## Device

[Elecrow CrowPanel ESP32 E-Paper 2.13"](https://github.com/Elecrow-RD/CrowPanel-ESP32-2.13-E-paper-HMI-Display-with-122-250):
250 × 122 dots, black and white, a dial and two buttons. Boards V1.0 and V1.2 carry different display
chips, the firmware tells them apart by itself.

## Run the server

```sh
cd server
bun install
APP_KEYS="myapp:$(openssl rand -hex 32)" bun run dev
```

| Variable | Meaning |
| --- | --- |
| `APP_KEYS` | `name:key` pairs separated by commas, keys of at least 32 characters. Without it no app can pair a device. |
| `DATA_DIR` | Where the database lives. Default: the current folder, `/data` in the container. |
| `PAIR_HINT` | Line below the pairing code, such as `example.com/pair`. |
| `ADDRESS_HEADER` | Header your proxy writes the caller's address to, used against abuse. Only set it behind a proxy that overwrites this header. |
| `PORT` | Default `3000`. |

`bun run samples` draws the sample cards as PNG files into `server/samples`, no device needed.

Run one instance per database: cards and presses live in the memory of that instance.

## Build the firmware

With [ESP-IDF 5.5](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/get-started/):

```sh
cd server && bun install && bun run samples
cd ../firmware && idf.py build && idf.py flash
```

`idf.py menuconfig`, menu “Desk card”, sets the address of your own server.

## License

[MIT](LICENSE). The font Inter is under the [SIL Open Font License](server/fonts/LICENSE.txt).
The setup page uses [ESP Web Tools](https://github.com/esphome/esp-web-tools), Apache 2.0.
