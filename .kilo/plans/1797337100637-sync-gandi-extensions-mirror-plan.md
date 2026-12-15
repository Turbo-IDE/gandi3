# Đồng bộ extension Gandi gốc về Turbo-IDE G3 (mirror tự host, lọc CCW ở tầng hiển thị)

## Bối cảnh đã kiểm chứng

- Turbo-IDE chỉ có ~20 extension đóng sẵn (`packages/editor/src/extensions/catalogue.ts`: 11 Scratch + `gandiScene`/`interpolation`/`gandiTilemap`/`gandiAnimation`/`gandiInput` + 4 engine local `public/engine/*.js`). ~90 extension của Gandi gốc **không nằm trong repo nào** — chúng đến từ extension-service bundle (webpack `main.js` + chunk catalogue `extensions.<hash>.js` + chunk lẻ từng extension, xem fixture thật ở `packages/editor/src/agent/__tests__/extensionServiceManifest.mjs:147-167` khẳng định 90 thẻ).
- Service được trỏ qua `VITE_GANDI_EXTENSION_SERVICES` (hoặc host bridge) tại `packages/editor/src/config/site.ts:41-46`, load trong VM qua `packages/vm/src/extension-support/extension-manager.js:385-405,1338-1420`. Turbo chưa cấu hình biến này → Extension Library trống phần official, project dùng bare-id extension hiện placeholder xám (đúng thiết kế ở `packages/editor/docs/features/extensions.md`).
- VM **fetch text service rồi execute bằng `new Function`** (`extension-load-helper.js:260-322,342`), không phải `<script src>` → `document.currentScript` không tồn tại lúc webpack runtime chạy. PublicPath (`r.p`) trong main bundle vì thế không rewrite bằng currentScript được.
- Card tên/mô tả/author/tag của official extension lấy từ `info`/`l10n` trong bundle qua `library.ts:68-113`; BEGINNER list 18 id nằm ở `ExtensionLibrary.tsx:57-62`.

## Quyết định đã chốt với user

1. **Mirror bundle về tự host trong repo**: `packages/editor/public/extensions-service/` (đi theo web build, desktop dist, embed). Không hotlink service của kukemc.
2. **Chỉ gồm extension service** — không cấu hình marketplace CCW, asset host, extension docs, translate proxy của bản gốc.
3. **Extension cần server CCW: ẩn khỏi kệ, giữ nguyên trong bundle** — không strip chunk. Project cũ vẫn load được qua `_officialExtensionInfo` như cũ; chỉ không hiện card để cài mới.
4. Tiêu chí ẩn: (a) chunk fetch thẳng `ccw.site`/`cocrea.world`/server CCW khác, hoặc (b) chức năng chính là cloud data/biến cloud/user/coin-kinh tế/chat/multiplayer cần backend CCW (kể cả qua `ccwAPI.hosts`). Giữ lại extension chỉ dùng `ccwAPI` phụ trợ và degrade êm khi host trống (`packages/editor/src/vm/ccwApi.ts:101-207`).

## Task 1 — Khám phá URL service thật của bản live

1. Mở `https://gandi.kuke.ink/editor/gandi/` bằng Chrome DevTools → Network → mở Extension Library → ghi lại request service bootstrap (`main.<hash>.js`-style, kèm các `static/js/extensions.<hash>.js`).
2. Đường dự phòng không cần browser: từ `main-<hash>.js` (entry trong HTML live) lần sang chunk `boot-<hash>.js` rồi `virtualFiles-<hash>.js`, grep literal URL/env đã bake (chunk này >5MB — dùng script local `curl` + cắt theo match, đừng nạp cả file vào editor).
3. Ghi URL nguồn vào `manifest.json` ở Task 2; URL này là input mặc định của script sync, không hard-code rải rác trong code editor.

## Task 2 — Script sync mirror

Tạo `packages/editor/scripts/sync-extension-service.mjs`, thêm script `"extensions:sync": "node scripts/sync-extension-service.mjs"` vào `packages/editor/package.json`. Script phải:

1. Nhận URL nguồn từ `--url <url>` hoặc env `GANDI_EXTENSION_SERVICE_URL`, mặc định đọc từ `public/extensions-service/manifest.json` cũ.
2. Fetch main bundle; parse publicPath `r.p` và bảng chunk `r.u` (pattern webpack runtime như fixture `extensionServiceManifest.mjs:20-23`). **Fail cứng** nếu không khớp pattern — không âm thầm ship bundle hỏng.
3. Fetch **toàn bộ** chunk trong bảng `r.u` (cả catalogue lẫn chunk lẻ từng extension + chunk deps, vì lazy-load lúc install/preview) giữ nguyên layout `static/js/`.
4. Rewrite publicPath: thay literal `r.p = "<host-gốc>/"` bằng biểu thức đọc global editor inject, fallback về đường dẫn tương đối:
   `r.p = window.__TURBO_EXT_SERVICE_BASE__ || "./extensions-service/"`.
   Giữ đúng 1 chỗ gán này để Task 4 còn xử lý được ở manifest extractor.
5. Ghi `public/extensions-service/manifest.json`: `sourceUrl`, thời điểm lấy, sha256 từng file, tổng số file/entry. Ghi `public/extensions-service/README.md`: nguồn, ngày mirror, license mặc định LGPL-2.1 theo từng extension (repo nguồn `Gandi-IDE/custom-extension`), cách chạy lại script. Xoá file hash cũ không còn trong bản mới (tránh phình repo).
6. Tự kiểm chứng trước khi ghi xong: parse lại main đã patch bằng `new Function` (đúng cách `prepareExtensionScript` làm), đảm bảo không lỗi cú pháp/module syntax.

## Task 3 — Audit CCW và danh sách ẩn

1. Chạy script sync xong, grep toàn bộ chunk mirror: `ccw\.site|cocrea\.world|ccwAPI|getUserInfo|cloud` (kèm đọc `description`/`info` trong catalogue chunk và block chính của từng extension nghi vấn).
2. Lập `CCW_DEPENDENT_EXTENSIONS: Record<string, string>` (id → lý do ngắn bằng tiếng Anh/chú thích một dòng) export từ `packages/editor/src/extensions/catalogue.ts` — một nguồn duy nhất cho mọi tầng hiển thị. Ví dụ diện chắc chắn phải rà: cloud-data/cloud-variable family, user/coin/economy, multiplayer/chat, `GandiAchievementAndLeaderboard`, `GandiEconomy`, `CCWData`.
3. Gỡ khỏi BEGINNER (`ExtensionLibrary.tsx:57-62`) mọi id rơi vào danh sách ẩn (kể cả `GandiEconomy`, `GandiAchievementAndLeaderboard` nếu audit xác nhận), để pill "新手推荐" không đếm hụt.

## Task 4 — Nối mirror vào editor (3 thay đổi nhỏ)

1. `packages/editor/src/config/site.ts` — `extensionServiceURLs()`: giữ thứ tự ưu tiên host bridge > `VITE_GANDI_EXTENSION_SERVICES` > **mặc định mirror trong repo**: `assetUrl('extensions-service/main.js')` (import từ `@/embed/assetBase`, giống cách ENGINE_EXTENSIONS lấy `assetUrl('engine/')` ở `catalogue.ts:106`). Guard `typeof window === 'undefined'` cho test/headless (`assetUrl` dùng `window.location`).
2. `packages/editor/src/extensions/services.ts` — trong `loadExtensionServices()`, trước khi gọi `loadGandiExternalExtensionServers()`: nếu URL service đang dùng là mirror đóng gói thì set `(window as any).__TURBO_EXT_SERVICE_BASE__ = new URL('./', mirrorURL).href`. Nếu env/host override sang bundle ngoài (chưa patch) thì **không** set global này để bundle gốc dùng publicPath literal của chính nó.
3. `packages/editor/vite.config.ts` — thêm `'extensions-service'` vào `EMBED_PUBLIC` (dòng 105) để embed build mang theo mirror.
4. Cập nhật chú thích ở `site.ts`/`services.ts` và `.env.example` (dòng 5-7): mặc định đã có mirror đóng gói, biến env chỉ để override.

## Task 5 — Lọc CCW ở tầng hiển thị (không đụng bundle/VM)

1. `packages/editor/src/extensions/library.ts` — trong `read()` (dòng 154-184), loại entry thuộc `CCW_DEPENDENT_EXTENSIONS` khỏi `extra` cùng cơ chế với `hidden` hiện tại (dòng 174), nhưng **luôn ẩn kể cả khi bật `__GANDI_SHOW_HIDDEN_EXTENSIONS`** (debug flag chỉ dành cho hidden của upstream). `_officialExtensionInfo` trong VM giữ nguyên → project cũ dùng extension CCW vẫn mở/chạy được, chỉ không có card.
2. Agent discovery parity: `packages/editor/src/agent/extensionDiscovery.ts` trích manifest từ text service độc lập với `library.ts` — áp cùng tập `CCW_DEPENDENT_EXTENSIONS` khi assemble danh sách `source=extension-service` để CLI/agent không liệt kê extension đã ẩn. (Đường `getExtensionLibraryState` đã được lọc sẵn qua `read()`.)
3. Manifest extractor: `packages/editor/src/agent/extensionServiceManifest.ts` đánh giá `r.p` dạng literal để dựng `chunkUrls` (dòng 382-419). Sau khi sync rewrite sang biểu thức global, mở rộng `evaluate` cho đúng pattern đã patch (`window.__TURBO_EXT_SERVICE_BASE__ || "<fallback>"` → coi vế trái là UNKNOWN nhưng vẫn lấy vế phải, hoặc map global thành `new URL('./', base)`). Kiểm chứng bằng fixture thật ở Task 6.

## Task 6 — Kiểm chứng

1. Fixture thật: `EXTENSION_MANIFEST_FIXTURE_DIR=<thư mục mirror> node --test src/agent/__tests__/extensionServiceManifest.mjs` (trong `packages/editor`) — test dòng 147 phải xanh: 90 entry, `GandiKamera` map đúng chunk, `manifestSourceUrls[0]` khớp `/extensions\./`. (Lưu ý: entryCount ở đây là số trong bundle gốc trước lọc CCW — test vẫn dùng bundle thô để đối chiếu.)
2. `pnpm --filter @gandi3/editor typecheck` và `pnpm --filter @gandi3/editor build`; xác nhận `dist/extensions-service/main.js` + `static/js/*` được copy.
3. Chạy tay (dev server): mở Extension Library — đếm card ≈ 90 − (hidden upstream) − (CCW ẩn) + builtin ~20; pill "新手推荐" khớp BEGINNER còn lại; thử cài 2–3 extension tiêu biểu (`box2d`, một extension media/utility, và official `GandiKamera` — xác nhận card dùng bản local qua `extensionURL` như hiện tại, không double-load), mở detail xem preview blocks.
4. Mở một project `.sb3` dùng bare-id extension (không URL) → extension tự load từ mirror, không placeholder. Tắt mạng DevTools chặn origin kukemc → library vẫn đầy đủ (bằng chứng mirror độc lập).
5. Desktop: build thử `pnpm build:desktop` (nếu môi trường có Tauri toolchain), mở Extension Library trong app — service load từ `assetUrl` nội bộ, không cần mạng.

## Rủi ro / ngoài phạm vi

- Upstream đổi layout webpack/hash: script sync fail cứng ở bước parse (Task 2.2) — chấp nhận, sửa pattern trong script thay vì ship hỏng.
- Một số extension giữ lại có thể vẫn gọi endpoint ngoài lúc chạy (font/icon/API công khai) — ngoài tiêu chí CCW, chấp nhận; ghi nhận trong audit nếu thấy.
- Mirror là code bên thứ ba chạy unsandboxed với tag `gandi` như trên bản gốc (preview tự động chạy, `preview.ts`) — mức tin cậy không đổi so với upstream; `README.md` trong mirror ghi rõ nguồn + license từng extension.
- **Ngoài phạm vi đợt này:** marketplace CCW theo id/link trang, asset host md5, extension-docs link, translate proxy `/api/translate/`, tự động hoá sync bằng CI (sync thủ công bằng script, chạy lại khi muốn cập nhật).
