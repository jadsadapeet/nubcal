# Help and commands

When someone adds the bot, or types anything it doesn't recognise, it replies with a help text. Typing `ส่งรูป` brings up camera and album quick replies.

## Sub-features

- `help-follow` sends the help text when someone adds the bot as a friend.
- `help-fallback` answers any other text with the help text.
- `send-photo` answers `ส่งรูป` with the camera and album quick replies.

## How to get to it (user POV)

- Add the bot as a friend.
- Type anything.
- Type `ส่งรูป`.

## Driving it with nubcal-verify

Preconditions:

- Doctor is all `OK`.

- **Add friend.** Run `node $V send follow`. The reply text starts `ส่งรูปอาหารมาได้เลย เดี๋ยวประมาณแคลให้` and mentions `"สรุปวันนี้"`.
- **Any text.** Run `node $V send text hello`. The reply is the same help text.
- **Send photo.** Run `node $V send text "ส่งรูป"`. The reply is `ถ่ายรูปอาหาร หรือเลือกจากอัลบั้มได้เลย`, with quick-reply actions of type `camera` and `cameraRoll`.

## Gotchas

- Text is trimmed before matching, so `" สรุปวันนี้ "` still counts as the summary command.
- Group and room chats are ignored entirely. A `source.type` other than `user` gets no reply.
