# Estampes 繁體中文說明

**和 AI 共用的視覺工作台，就在對話裡。**

把照片放上畫布，一起指著看；在同一個地方畫圖、作圖、量測。Estampes 是開源、自架的 MCP 伺服器，附 MCP Apps 畫面，可接 Claude 與 ChatGPT。

[![M8ven Score](https://m8ven.ai/badge/mcp/curium-3391-estampes-gzwn2t?v=555a26cb79941f5f59b88979b3085efa)](https://m8ven.ai/mcp/curium-3391-estampes-gzwn2t?s=readme)

[English](../../README.md) · 繁體中文

**[直接在瀏覽器試用](https://curium-3391.github.io/Estampes/)**（腳本示範，不用安裝）

![AI 框錯晶片，使用者把框拖到對的那顆，AI 讀出修改。](../images/demo.gif)

<sub>實際的 Estampes 畫布，跑在模擬的對話主機上；對話是示意腳本。照片：<a href="https://zenodo.org/records/3886553">PCB DSLR Dataset</a>，CC BY 4.0，已裁切。</sub>

## 為什麼需要它

「接頭旁邊那一顆」這種話很難講清楚。於是你截圖、另外開軟體畫圈、重新上傳，結果還是被問「哪一個？」。用 Estampes，你和 AI 看的是同一張畫布：它標出位置，你把標記拖到正確的地方，它看得到你改了什麼。

## 可以拿來做什麼

**一起看電路板。** 拍一張照片，AI 框出晶片、寫下讀得到的絲印；你直接在圖上修正框線，或否決它的說法。

**把公式變成會連動的圖。** 「微分後兩條一起畫。」計算機負責運算，Flow 把結果交給函數圖；改第一步再重跑，整組一起重畫。

**從示波器照片讀出波形**（實驗中）。校正螢幕、校準格線、把曲線描成數據，不用接儀器介面。準確度仍在改進。

## 功能

### 看圖與指認

- 框、箭頭、線、手繪和文字，雙方都能畫；圖層可隱藏、鎖定、排序。原圖永遠不會被修改。
- 以原始解析度放大；AI 可以先做對比增強、二值化、邊緣偵測或加格線再判讀。
- AI 的每個說明都是附信心與證據的主張。只有你或工具能讓它成為已驗證，否決過的會被記住。
- 兩張圖並排比對，或在一個工作區放最多 24 張。

### 繪圖與圖表

- 從空白畫布開始，或直接畫在照片上：線、曲線、圖形、填色、文字、群組、吸附。
- 函數圖、參數式與隱函數曲線、3D 曲面和資料點是可編輯的物件。標記可固定在畫面、座標或曲線上。
- 把看到的畫面下載成 PNG 或 SVG。

### 量測與取數據

- 校準比例後量距離、面積、角度，附不確定度。
- 校準圖表或螢幕的座標軸，把曲線描成數值。
- 兩張照片對位、做差異；分割區域後逐一確認。
- 轉 PDF 頁面；偵測候選的線、圓、亮點，以及（選裝）文字。

### 計算與串接

- **計算機：** 用 SymPy 精確計算，在獨立的隔離容器裡執行。
- **Flow：** 把一個模組的型別化結果接到另一個模組，只重算有變動的部分。
- **Store：** 模組需要明確權限，每次變更由你核准。第三方模組可以保存自己的資料，並在沙盒框架裡顯示自己的面板。天體定位模組會把照片上傳到 nova.astrometry.net。

辨識是 AI 的工作。Estampes 負責像素、座標和狀態，不確定的就標成不確定。

## 快速開始

Docker（amd64、arm64，包括 Raspberry Pi、NAS、迷你電腦）：

```sh
git clone https://github.com/Curium-3391/Estampes.git
cd Estampes
cp .env.example .env
docker compose --profile tunnel up -d
docker compose logs estampes | grep tunnel
```

最後一行會印出連接網址 `https://….trycloudflare.com/mcp?key=…`。網址含有金鑰，不要給別人看。

- **Claude：** **Customize → Connectors → Add custom connector**，貼上網址但不要加 `?key=…`，按 Connect，在你伺服器的授權頁輸入金鑰。見 [Connecting Claude（英文）](../DEPLOYMENT.md#connecting-claude)。
- **ChatGPT 網頁版：** **Plugins → Add custom MCP server**，貼上完整網址，選 **No authentication**。

Claude 不會把附件交給工具：請它打開上傳畫布，再按「選擇圖片／拍照」。

臨時通道每次重啟都會換網址。長期使用請看[部署說明（英文）](../DEPLOYMENT.md)（反向代理、具名通道、Heroku、Render、所有設定）。

本機開發（Node 22）：

```sh
npm ci
npm test
npm start          # http://localhost:8787/mcp
```

## 目前進度

| 範圍 | 在真實對話中試過 |
| --- | --- |
| 上傳、畫布、標記、圖層、縮放、並排比對 | ChatGPT（網頁與手機） |
| 畫布上傳、標記、讀回你的修改、函數圖、計算機、跨模組 Flow | Claude（2026 年 12 月） |
| 安裝簽章模組、模組自己的沙盒面板 | ChatGPT（網頁、iOS）與 Claude（網頁、Windows 桌面版、iOS），由隊友測試；安裝流程是在 Claude 上跑的 |
| 其餘多數功能，包括較新的繪圖工具 | 只有自動化測試與模擬宿主測試 |

細節見[相容性（英文）](../COMPATIBILITY.md)。

使用前要知道：

- **一台伺服器一位擁有者。** 存取金鑰是共用密碼，不是個人帳號。沒有官方代管服務。
- **請備份資料。** 預設儲存能承受程序被強制結束，但還沒通過斷電驗證。儲存資料夾和 `uva-beta` volume 都要備份（見[備份與還原（英文）](../BACKUP-RESTORE.md)）。
- **不保證辨識正確。** Estampes 不替模型判斷「這是什麼」。
- **語言：** 英文與繁體中文。對話程式沒回報語言時，用 `ESTAMPES_DEFAULT_LOCALE` 指定。
- ChatGPT 外掛不能在 ChatGPT 自己顯示的圖片上疊圖層，所以圖片要在 Estampes 畫布開啟。

## 文件

先看[快速開始](../QUICKSTART.md)、[教學](../tutorials/README.md)或[使用指南](../USAGE.md)。除本頁外，多數文件是英文。

<details>
<summary>所有文件</summary>

| 文件 | 內容 |
| --- | --- |
| [快速開始（英文）](../QUICKSTART.md) | 從部署到第一個標記，每一步的預期結果與失敗時怎麼辦 |
| [教學（英文）](../tutorials/README.md) | 標註照片、分析 PDF 頁面、解算星空照片；可自行產生的範例素材 |
| [相容性（英文）](../COMPATIBILITY.md) | 哪些客戶端、平台與選用功能被測過，以及怎麼測的 |
| [部署（英文）](../DEPLOYMENT.md) | Docker、臨時通道、Heroku、Render、連接 ChatGPT 與 Claude、環境變數、儲存內容 |
| [備份與還原（英文）](../BACKUP-RESTORE.md) | 儲存了什麼、備份、還原、升級與回復、金鑰外洩後怎麼辦 |
| [疑難排解（英文）](../TROUBLESHOOTING.md) | 連不上伺服器、圖片載入失敗、畫布異常、計算機不可用、模組權限錯誤 |
| [安全政策（英文）](../../SECURITY.md) | 單一擁有者的安全模型，以及如何私下回報漏洞 |
| [開發指南（英文）](../DEVELOPMENT.md) | 環境設定、各種測試、程式碼導覽、公開介面與內部實作、入門工作 |
| [模組快速入門（英文）](../modules/QUICKSTART.md)、[模組測試（英文）](../modules/TESTING.md) | 建立、測試、簽章並安裝模組；宣告式、WebAssembly、http 三種路徑 |
| [模組發佈（英文）](../modules/DISTRIBUTION.md)、[外部開發者驗收（英文）](../modules/ACCEPTANCE.md) | 發佈簽章的套件索引、在伺服器上加入來源；外部開發者驗收流程與結果 |
| [發布流程（英文）](../RELEASE.md) | 給維護者：版本順序、Docker 映像標籤、發布前檢查、回復 |
| [文件維護（英文）](../DOCUMENTATION-MAINTENANCE.md) | 給貢獻者：`npm run docs:check` 檢查什麼、改程式時要同步更新哪份文件 |
| [使用指南（英文）](../USAGE.md) | 在 ChatGPT 或 Claude 裡使用畫布：每個工具、選取與編輯標記、圖層、縮放、並排比對、匯出 |
| [工具一覽（英文）](../TOOLS.md) | MCP 工具與 HTTP 端點 |
| [影像管線（英文）](../IMAGE-PIPELINE.md) | 原檔、衍生檢視、精確的座標轉換、PDF 頁面、分析引擎 |
| [UVA 儲存（英文）](../UVA-BETA.md) | 預設的儲存引擎：設定、限制、匯出、退回舊檔案格式 |
| [UVA 斷電模擬（英文）](../UVA-POWERLOSS.md) | 怎麼模擬斷電來測試儲存，以及還沒通過驗證的部分 |
| [工作區（英文）](../WORKSPACES.md) | 多張圖放在一起；合併、拆分、複製、連結；`.estampes` 檔 |
| [模組（英文）](../MODULES.md) | 模組系統、Store、套件、背景工作、天體定位、清單 v2、模組資料與檢視、能力搜尋 |
| [Flow（英文）](../FLOW.md) | 串接模組結果：圖的格式、執行、儲存與 Flow 畫面 |
| [模組資料與檢視（英文）](../modules/MODELS-AND-VIEWS.md) | 給模組作者：儲存模型、宣告式與沙盒檢視 |
| [衍生綁定（英文）](../DERIVED-BINDINGS.md) | 跟著來源更新的物件 |
| [介面語言（英文）](../I18N.md) | 語言怎麼決定、哪些已翻譯、哪些已實測 |
| [計算機邊界（英文）](../CAS-BOUNDARY.md) | 計算機模組與核心的分界決策紀錄 |
| [科學計算機（英文）](../CAS.md) | SymPy 計算機模組與它的隔離容器 |
| [工作台（英文）](../WORKBENCH.md) | 畫布與計算機以視窗形式放在同一個小工具裡 |
| [畫布讀取（英文）](../CANVAS-READS.md) | `render_canvas`：把已存的畫布讀成像素 |
| [影像功能對照（英文）](../IMAGE-CAPABILITIES.md) | 影像工具涵蓋與不涵蓋的範圍 |
| [面板與版面（英文）](../SURFACES.md) | 面板與各裝置的版面（`estampes.surface/1`） |
| [視覺協定 2](../PROTOCOL-V2.md) | `estampes.visual/2`：描述整張畫布的 JSON 格式，含每個說法的證據與驗證狀態，不綁定 ChatGPT |
| [視覺協定 1（英文）](../PROTOCOL-V1.md) | 舊版格式，仍可讀取 |
| [願景](../VISION.md) | 想解決的問題、使用情境、非目標 |
| [架構](../ARCHITECTURE.md) | 伺服器、畫布小工具與 AI 如何分工（英文） |
| [變更紀錄](../../CHANGELOG.md) | 各版本的變更 |
| [開發歷程](../history/README.md) | 早期里程碑筆記與舊版協定草稿 |
| [貢獻（英文）](../../CONTRIBUTING.md)、[行為準則（英文）](../../CODE_OF_CONDUCT.md)、[求助管道（英文）](../../SUPPORT.md) | 歡迎哪些貢獻、互動規範、去哪裡發問 |
| [AI 代理規則（英文）](../../AGENTS.md) | 給在本專案工作的 AI 程式助手的規則 |
| [公開前檢查清單（英文）](../PRE-PUBLIC-CHECKLIST.md) | 給維護者：把儲存庫設為公開前要確認的事項 |

</details>

## 授權

[Mozilla Public License 2.0](../../LICENSE)。你可以使用、修改和重新散布 Estampes，也可以放進閉源或商業產品裡；但散布時，對 Estampes 本身檔案所做的修改，必須以 MPL 2.0 公開。

名稱取自德布西的鋼琴曲集《版畫》（*Estampes*, 1903）。
