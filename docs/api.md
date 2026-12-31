# Interface, version 1

Every key goes into `Authorization: Bearer <key>`. Errors answer `{"error": "..."}`.

## For the device

| Request | Answer |
| --- | --- |
| `POST /v1/devices` `{"width":250,"height":122}` | `201` `{"id","token","code","minutes"}`. The token is the device's key and is shown only here. |
| `GET /v1/frame` | `200` with the picture, `204` nothing to show, `304` unchanged (send `If-None-Match`), `401` register again. A device that lost its app or whose code ran out gets the picture of a fresh code, its key stays the same. With `?wait=25` an unchanged picture waits up to that many seconds for the next one. |
| `POST /v1/input` `{"kind":"choice","card":"…","index":0}` | `204`, or `409` if the card has changed in the meantime or has no choices |
| `POST /v1/input` `{"kind":"menu"}` or `{"kind":"exit"}` | `204` |

Until an app has claimed the device, the picture shows the pairing code.

**Picture:** `X-Frames` pictures follow each other, one per choice, each with that choice selected, or one per page.
The dial moves through them without asking the server. `X-Focus` is the one to start with, `X-Card`
is the id of the card, percent-encoded. Send it back in `card` just as it came.

One picture is `width` lines of `height / 8` bytes, rounded up. The screen lies on its side: the
first line is the leftmost column, from top to bottom. The highest bit comes first, 1 is white.

## For the app

| Request | Answer |
| --- | --- |
| `POST /v1/claims` `{"code":"482913"}` | `201` `{"id","width","height"}`, `404` unknown or expired |
| `PUT /v1/devices/:id/card` | `204` |
| `DELETE /v1/devices/:id/card` | `204`, the device keeps its last picture |
| `GET /v1/inputs?after=0&wait=25` | `{"run","inputs"}`: presses on all your devices, as `{"seq","device","kind","card","choice","at"}`. Waits up to `wait` seconds for the first one. Pass the last `seq` as `after` next time, that also confirms receipt. |
| `DELETE /v1/devices/:id` | `204`, the device loses its card and shows a fresh code |

**Card:** only `id` and something to show are required.

```json
{
  "id": "table-1",
  "eyebrow": "Tonight",
  "headline": "Book a table for two?",
  "lines": ["Da Marco · today, 19:30"],
  "progress": 0.5,
  "choices": [{ "id": "yes", "label": "Yes" }, { "id": "later", "label": "Later" }],
  "focus": 1,
  "menu": "Menu",
  "exit": "Back",
  "image": "<PNG as base64>"
}
```

Instead of `choices` a card can have `pages`: up to two more pages that the dial turns to, each with
`eyebrow`, `headline`, `lines` and `menu`. The image stays, small dots next to the dial show the page.
Pressing goes back to the first page and tells the app nothing.

```json
{
  "id": "day",
  "eyebrow": "Thursday, 31 December",
  "headline": "Nothing else today",
  "pages": [{ "eyebrow": "Tomorrow", "headline": "15:00 Walk", "menu": "Today" }]
}
```

Up to three lines and three choices. Short choices become buttons, long ones become rows. The image
stands at the bottom left, 83 dots wide at most, and the text starts right beside it. A PNG that is 122
dots high keeps every dot as drawn. Put the choice that does no harm into `focus`, so
an accidental press has no effect. If a card is too full, the image goes first, then the last lines.

Cards are gone after a restart of the server. `run` then has a new value, and the app sends its current
cards again.
