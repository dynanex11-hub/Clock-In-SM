# Yonny SM · Staff Clock-In

Tablet page for staff clock-in / clock-out at Yonny 鱼你 AEON Seri Manjung.

- `index.html` – the tablet page (EN / 中文 / မြန်မာ). Paste the Apps Script `/exec` URL into `const API`.
- `Code.gs` – Apps Script back end, bound to the Google Sheet "Yonny SM Clock-In" (dynanex11@gmail.com). Setup steps are at the top of the file.
- `mediapipe/` – on-device face detector (MediaPipe Tasks Vision 0.10.14, Apache-2.0). Nothing leaves the tablet except the snapshot that is saved with the punch.

How it works: staff tap their name → 4-digit PIN → front camera waits for a face and takes a snapshot → Google server time is recorded in the Sheet, the photo goes to Drive. Only tablets registered with the admin code can clock in.

- `shift/` – "My Shift": staff check their own roster on their own phone (name + PIN, read only). It reads the "Roster" tab of the same Sheet through the same `/exec` URL.
