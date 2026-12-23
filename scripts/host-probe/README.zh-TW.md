# U0.5 主機探測:給 #2.0 作者的測試說明

目的:查出 ChatGPT、Claude 桌面版與手機版、非 Chromium 瀏覽器,能不能跑 Estampes 的 `sandboxed-web`(模組自己的 HTML/JS 放在隔離 frame 裡),以及模組檔案送進 widget 要多久。**沒跑過的就是「未驗證」,請不要猜。** 目前只有你在 claude.ai 網頁版(Edge/Chromium)量過。

## 要準備的東西

在 `scripts/host-probe/` 裡的三個檔案:`probe-server.mjs`、`probe-widget.html`、`RECORD-SHEET.md`。另外需要一份 Estampes 原始碼(已 `npm ci`),以及能把本機服務變成 https 的方法(例如 `cloudflared tunnel --url http://127.0.0.1:8799`)。

## 每個主機/裝置的步驟(約 10 分鐘)

1. 在 Estampes 資料夾執行 `node scripts/host-probe/probe-server.mjs`,它只聽 `127.0.0.1:8799`,結果寫到執行位置的 `probe-results.jsonl`,碰不到 Estampes 的資料。
2. 用 tunnel 取得 https 網址。
3. 在要測的主機加一個自訂連接器,網址是 `<https 網址>/mcp`(和 Estampes 的連接器分開,測完請移除)。
4. 開新對話,說「call probe_open」,在 widget 按 **Run all**,再按 **Copy results**,把貼上的 JSON 連同日期、裝置、系統一起交給我,或填進 `RECORD-SHEET.md` 的表格。
5. 依下列順序測,每一列各一次:ChatGPT 網頁、Claude 桌面版、Claude 手機、ChatGPT 手機、Safari(經 claude.ai 或 ChatGPT 網頁)、Firefox(同上)。做不到的就在該列寫「無法測」與原因。

## 看什麼

- 巢狀的 `sandbox` frame 能不能跑 script、能不能用 MessageChannel 通訊,子 frame 的 origin 要是 `null`。
- 沒有 `sandbox` 的 frame 能不能讀到父文件(這就是 Estampes 一律加 `sandbox` 的原因)。
- 主機的 CSP,尤其 `frame-src` 是否擋 `blob:` / `data:`。
- 傳輸時間:14 次約 93 KB 的呼叫、一次 256 KB、一次 1300 KB。單次太大被拒絕時,把錯誤訊息原文記下來。

## 重要限制

- 這些結果決定傳輸方式(D5)與每個主機是否支援,所以請照實記錄,包含失敗。
- 探測包不含 Estampes 的 `sandboxed-web` 本身。U3 已合併,但「frame 自己導航到外部網址會不會送出請求」這項,要等有實際的 `sandboxed-web` 模組才能在各主機測;目前只在本機 Chromium 驗證過。
