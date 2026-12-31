# Third-party notices

The project license for original Guanlan material is MIT + No Capture
(MITNC-1.1). See `LICENSE` for the full terms. The original MIT grant for
earlier releases and MIT-licensed contributions is preserved below.

Third-party components retain their own licenses; the project license does not
relicense them or grant rights to third-party market data.

| Component | License | Included notices |
| --- | --- | --- |
| Vela 0.11.0, LuxAlgo | Apache-2.0; retain upstream attribution requirements | `prototype/vendor/VELA-LICENSE.txt`, `prototype/vendor/VELA-NOTICE.txt` |
| https-proxy-agent 7.0.6; proxy-from-env 1.1.0; agent-base; debug; ms | MIT | Corresponding `node_modules` LICENSE files; full texts in desktop `THIRD-PARTY-LICENSES.txt` |
| ws 8.23.1 | MIT | `node_modules/ws/LICENSE`; `WS-LICENSE.txt` in desktop bundles |
| AWS SDK for JavaScript S3 client and bundled dependencies | Apache-2.0 and other upstream licenses | Package license files in desktop `THIRD-PARTY-LICENSES.txt` |
| hash-wasm 4.13.0 (Argon2id) | MIT | `prototype/vendor/HASH-WASM-LICENSE.txt`; bundled in desktop `THIRD-PARTY-LICENSES.txt` |
| Capacitor core, Android, iOS and official Filesystem / Share / Local Notifications plugins | MIT | Package LICENSE files, included in mobile `THIRD-PARTY-LICENSES.txt` |
| AndroidX libraries | Apache-2.0 | AndroidX upstream notices; Apache license text in bundled Vela license |
| Electron 45.6.1 and Chromium | MIT and upstream component licenses | `LICENSE.electron.txt`, `LICENSES.chromium.html` in desktop distributions |

Vela's visible chart attribution is retained. The bundled Vela build also
includes the original tools implemented in this repository. EzyView, DMCharts,
OpenChart and OpenMarket informed product research and interaction design;
their trademarks, proprietary assets and application distributions are not
relicensed or included by this license.

The Vela 0.11.0 bundle is modified by `build/vela-patches.mjs` for candle density, axis typography, zoom limits, wheel normalization, touch gestures and loading-animation cleanup. These source patches are reapplied at build time and fail if the pinned upstream patterns change. Upstream copyright, license, NOTICE and visible attribution are retained.

## Earlier MIT releases and contributions

The following notice applies to material previously distributed under MIT,
including the contributions in pull requests #1 and #3.

```text
MIT License

Copyright (c) 2026 Felix-Theodore-Zeng and contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
