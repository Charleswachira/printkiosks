# Third-party notices

## QRCode.js implementation

The bundled QR matrix implementation in `js/qrcode.js` is derived from the QRCode.js source by Kazuhiko Arase, distributed under the MIT License. It is vendored locally so the station and job QR cards do not depend on a third-party QR CDN at runtime.

Copyright (c) 2012 Kazuhiko Arase

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.


## SumatraPDF 3.6.1 (Windows PDF printing)

The Windows PrintKiosk connector downloads the official SumatraPDF 3.6.1 portable archive directly from `sumatrapdfreader.org` on the first customer print. The archive is not bundled in this ZIP. The connector verifies the published SHA-256 checksum before extracting the PDF engine into the current Windows user's `%LOCALAPPDATA%\PrintKiosk\tools` folder.

- Project: https://www.sumatrapdfreader.org/
- Version: 3.6.1 portable (architecture-specific)
- License: GPL-3.0-only and bundled BSD-2-Clause components
- 64-bit archive SHA-256: `98b33a518d42986856d225064b0cd2d3643ecf78cbf84ab873d26cc51877a544`
- 32-bit archive SHA-256: `670e694a5c91633d28ab0df689b4dbf92021183cfe82270ae552cb617a0a07ed`
- ARM64 archive SHA-256: `f21091ca6741e4049b0ca375121708a7959803d39336f0468084808943667ffe`

SumatraPDF is a separate third-party component, not part of the PrintKiosk application license. See the project's own licence and distribution terms.

## External integration research (not included as active functionality)

- Safaricom Daraja 3.0 developer portal: https://developer.safaricom.co.ke/ . PrintKiosk does not yet initiate or verify M-Pesa transactions.
- Supabase Queues / pgmq documentation: https://supabase.com/docs/guides/queues . The current release uses its own private database queue, not pgmq.
- Supabase private Storage and signed downloads: https://supabase.com/docs/guides/storage/serving/downloads .
