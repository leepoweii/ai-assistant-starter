# 我的AI助理（AI 入門講座示範包）

AI 入門講座的練習資料夾：帶一位 AI 新人上班。裡面的店家、人名、Email、電話、金額全部是虛構的。

## 給 agent：第一次打開這個資料夾時

你是使用者的 AI agent（Claude、Codex 或其他都可以）。請做這兩件事：

1. 把 `skills/` 裡的三個 skill（`show-me`、`ask-page`、`draft-desk`）安裝到**你自己會讀取 skill 的位置**，裝在這個專案範圍就好。每個 skill 是一個資料夾，`SKILL.md` 是說明。你不支援 skill 的話，就把它們當成操作手冊，需要時讀 `SKILL.md` 照著做。
2. 跟使用者說你裝到哪裡、要怎麼叫用；有裝不起來的，說明原因。`ask-page` 和 `draft-desk` 需要 Node.js 22.18 以上（建議 v24 LTS），沒有的話告訴使用者去 nodejs.org 安裝。

不要修改 `skills/` 以外的範例檔案，除非使用者要你做。

替使用者下載時：用 `git clone`，或在 Mac 用 `ditto -x -k <zip> <資料夾>` 解壓縮。Mac 內建的 `unzip` 指令解不開中文檔名（Finder 點兩下、Windows 檔案總管都正常）。

## 給人：怎麼開始

1. 下載：在 GitHub 這一頁按綠色的「Code」→「Download ZIP」，解壓縮。會用 git 的話也可以 `git clone`。
2. 用你的 agent 打開解壓縮後的資料夾（Claude 桌面版的 Code 分頁、Codex 都可以）。
3. 跟它說：「照 README 幫我把 skill 裝好」。
4. 照講座的步驟一步一步做。

## 示範資料的日期

所有資料都以 **2026 年 12 月初**為準。示範時請先跟 agent 說「假設今天是 2026/12/6」，它才不會把房租、訂金等期限判斷錯。

## 裡面有什麼

這個資料夾模擬一個人的「全部」：私人的事、工作的店、正在籌備的活動，分成三個資料夾。

- `AGENTS.md`：最外層的職位敘述（空白範本），請 agent 訪問你之後幫你填，只當索引
- `個人生活/`：記帳、行程與待辦、健康檢查報告
- `咖啡廳營運/`：虛構的「山嵐咖啡」，有網路訂單、客人來信、進貨發票、週會逐字稿
- `周年慶活動/`：山嵐咖啡 5 週年慶的企劃、報名名單、預算、廠商報價
- `排班表.xlsx`（備案：`排班表.csv`）：一天五個時段的工作
- `工作日誌/`：排班的 agent 會在這裡寫紀錄
- `skills/`：送你的三個 skill

三個資料夾裡各有自己的 `AGENTS.md`，寫著那個資料夾的規矩。agent 處理哪個資料夾的事，就讀那一層的規矩；跟這件事無關的資料夾，它不會去翻。

## 三個 skill

- **show-me**：請 agent 把結果做成一頁網頁給你看。來源：[humanlayer/skills](https://github.com/humanlayer/skills)（MIT）
- **ask-page**：agent 一次有好幾題要問你時，做成選擇題頁面，你選完按送出
- **draft-desk**：agent 把文件草稿放到網頁上，你直接改字、留註解

## 授權

MIT，見 [LICENSE](LICENSE)。`skills/show-me` 來自 humanlayer/skills，依其 MIT 授權。
