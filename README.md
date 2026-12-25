# 卡图打印助手 · v0.1

一个**纯浏览器本地处理、手机优先**的静态网站：选几张卡图，选每款份数，一键生成可打印的 A4 Word 和 PDF。图片不上传服务器，不需要注册、数据库、API 密钥或服务器。

页面口号是「选好图，直接出打印稿」。

公网试用地址：<https://glittering-vacherin-904db7.netlify.app/>

## 现在能用什么

- 简体中文单页；390×844 手机与 1440 宽桌面均已实机自动化验证。
- 一次多选 JPG／PNG／WebP；文件按内容识别格式，不只信扩展名。
- 已经符合卡牌比例的整图直接排版，不重压缩、不改变内容；WebP 整卡会无损转成 PNG 以适合 Word／PDF。
- 清晰正放的官方宣传图版式自动裁出卡面；不提供手动拖动或透视调整。
- **宁可拒裁，不错裁**：识别不可靠的图标红并显示「未识别到完整卡片，请先裁好再上传」，其他成功的卡照常出稿。
- 固定内置模板：A4 竖版、3×3、卡宽 63 mm 等比适配 88 mm 卡位、4 mm 间距、整组居中；每张卡按上传顺序连续重复。
- 整批统一份数 1–9，默认 4；页数按 `ceil(成功款数 × 份数 ÷ 9)` 自动增加。
- 同时生成可编辑 `.docx` 和 `.pdf`，两者坐标误差小于 0.001 mm。同一张卡的多份只嵌入一次。
- 不接统计、在线字体、远程图片或后端；页面加载完成后，选图、处理、导出期间没有任何 HTTP 请求（真实浏览器已测）。
- 关闭／刷新／清空即不保留素材与输出；没有 `localStorage`、`sessionStorage`、cookie 或 IndexedDB 数据。下载文件由用户自己保管。
- 简短使用提示与生成前确认，保持纯工具定位，不展示、不传播、不提供图库。

## 自动裁剪的实际边界

第一版的「自动裁剪」是一个**可解释、可测试的版式识别器，不是通用 AI 看图**：

1. 图片本身宽高比在 0.68–0.75 → 当作完整卡图直接使用。
2. 否则检查是否为 1280:1024（含等比缩放）的官方宣传图版式，再在四个方向上验证卡片轮廓的连续、同向亮度跃迁 → 高置信度才裁出，否则拒绝。

已用私有的真实样例回归：5 张不同边框颜色的官方宣传图原图、它们缩小到 1024×819 和 1052×842 的 10 个变体，以及本次最新的 EX14-062 真实宣传图，全部自动裁出完整卡面；新图裁为 387×540，旧版式原图裁为 471×656。另验证了随机噪声同宽高比图片会被拒绝。

**不承诺**：任意手机拍照、倾斜透视、反光、遮挡、低对比大片白边、其它官方版式的海报或带复杂 UI 的随手截图。它们应被拒绝并提示先裁好再传；如果以后需要覆盖它们，这是独立需求和额外风险，不是调一个阈值就能保证。

## 工程护栏（第一版默认）

| 项目 | 限制 |
|---|---|
| 单批数量 | 最多 20 张 |
| 单张大小 | ≤ 15 MiB |
| 整批大小 | ≤ 60 MiB |
| 格式 | JPG／PNG／WebP；不支持 HEIC、GIF、PDF、ZIP |
| 份数 | 全局统一整数 1–9，默认 4 |
| 模板 | 固定 A4 3×3；不改卡宽、边距、间距 |

限制值集中在 `src/lib/spec.ts`。超限或格式不对的文件不会加入批次，界面会明确列出原因。

## 本地运行

需要 Node.js ≥ 22.12 和 pnpm 11。

```bash
cd web
pnpm install
pnpm dev
```

开发地址默认 `http://127.0.0.1:5173/`。

生产构建与本地预览：

```bash
pnpm build
pnpm preview --port 4173
```

构建产物在 `dist/`，全部是相对路径静态文件，可放到任何静态托管，不需要 Node 服务器。

## 自动测试与证据

```bash
pnpm typecheck        # TypeScript 严格检查
pnpm test             # 23 条纯规则单测：版式几何、份数/分页、格式/护栏、识别/拒裁
pnpm build
# 另一个终端保持 pnpm preview --port 4173 运行：
pnpm test:e2e         # 真实 Chromium 完成混合批次、12款×4份、份数1/9等全流程
python tests/validate_exports.py artifacts/e2e
```

- `tests/e2e.mjs` 默认找 Windows 的 Chrome 路径；其他位置／系统设置 `CHROME_PATH`，其他地址设置 `E2E_URL`。
- 如果临时预览托管带访问密码门（如 Netlify 匿名部署），用环境变量 `E2E_SITE_PASSWORD` 传入密码，测试会先过密码门再跑同一套验收；不要把密码写进源码或报告。
- 端到端会下载实际生成文件到 `artifacts/e2e/`。`validate_exports.py` 需要 Pillow、lxml、pypdf（本任务环境自带）。它同时解析 Word DrawingML 与 PDF `cm/Do` 矩阵，逐页逐格核对实际导出坐标、像素比例、唯一图片复用、页数。
- 私有真实宣传图不在公开仓库中；`tests/e2e.mjs` 如找不到它，会自动只用仓库里的自制合成宣传图继续跑。`artifacts/` 全目录被 `.gitignore` 排除，里面的下载样本和截图不要提交公开仓库。
- `tests/fixtures/` 里的全部示例卡图、海报和版式都是本项目用合成图形生成的假卡，不是任何游戏的真实卡牌或官方海报。

最近一次本地验证（2026-12-25）：23/23 单测通过；浏览器 3 个场景全部通过、零控制台错误、零页面异常；页面加载后上传与导出网络请求数 0；导出的 3 份 Word/PDF 每份均逐格匹配，Word 与 PDF 最大坐标差 0.00001 mm。

## 目录

```text
web/
├─ src/
│  ├─ App.tsx                  手机优先的页面状态、选图、隐私、下载交互
│  ├─ styles.css               视觉变量、布局、响应式与动效
│  ├─ components/Icons.tsx     内联 SVG 图标，无外链
│  └─ lib/
│     ├─ spec.ts               版式、份数、上限、分页唯一真源
│     ├─ detect.ts             内容格式识别、整卡比例、官方版式自动裁剪
│     ├─ validation.ts         文件格式/大小/数量/总量护栏
│     ├─ browser-process.ts    浏览器解码、裁切、转 PNG、失败原因
│     ├─ export-docx.ts        docx 浮动图片生成可编辑 Word
│     └─ export-pdf.ts         pdf-lib 按 mm 坐标生成 A4 PDF
├─ tests/                      纯规则单测、真实浏览器 e2e、合成样例、导出检查
├─ public/favicon.svg          自绘小图标
├─ DESIGN.md                   视觉方向与取舍
├─ .github/workflows/deploy-pages.yml
└─ dist/                       pnpm build 后的静态产物（不提交）
```

## 发布到免费 HTTPS 链接

仓库已经准备 GitHub Pages 工作流。需要一个 GitHub 账号（本机尚未配置，所以公网部署这一步还没执行）：

1. 登录 GitHub，新建一个 **Public** 仓库，例如 `card-print-studio`；不要勾选自动生成 README／.gitignore。
2. 在本目录把 `main` 分支推到仓库（见下方命令）。仓库根应为 `web` 内的这些文件，不要把工作区的 `素材/`、`原稿备份/` 或 `artifacts/` 公开。
3. GitHub 仓库 → Settings → Pages → Build and deployment → Source 选 **GitHub Actions**。
4. 推送后仓库的 Actions 会安装锁定依赖、跑类型检查与 23 条单测、构建并发布；完成后在 Actions 的 deploy 日志或 Pages 设置里得到 `https://<账号>.github.io/<仓库名>/`。
5. 先在自己的手机蜂窝网络与电脑打开做 P0 可达性冒烟测试；给 3–5 位熟人试用。

```bash
git remote add origin https://github.com/<你的账号>/card-print-studio.git
git push -u origin main
```

推送时 GitHub 可能弹出浏览器登录或要求 Personal Access Token，按官方界面提示完成即可；不要把 token 写入源码、README 或提交。

临时演示：Netlify 官方 CLI 支持无账号匿名部署（`netlify deploy --prod --allow-anonymous --dir dist --no-build`），会生成带访问密码的临时 HTTPS 地址；未在约一小时内认领会被移除。它只适合临时演示，不应作为长期公开地址。认领链接／访问密码属于临时凭据，只放本机私有记录，不提交仓库。

**中国大陆可达性**：纯静态文件本身没有地域依赖，但 GitHub Pages 的 `github.io` 在大陆的访问速度／可用性没有官方 SLA 保证；本机环境也无法替你的运营商实测。如果目标手机网络打不开，同一个 `dist/` 可以原样换到其它免费海外静态托管；正式追求大陆稳定访问时，再评估域名、备案或境内加速，不在本次零成本范围。

## 已知未完成／后续候选

- 未配置你的 GitHub 账号，因此尚无真实公网链接；`http://127.0.0.1:4173/` 是当前本机预览。
- 未在真实 iPhone Safari、真实 Android 手机上点按验收；已做 Chromium 390×844 手机视口与真实系统 Chrome 的桌面完整流程。真机上如果遇到系统分享／下载交互差异，应作为 P4 的用户验收。
- 未在 Microsoft Word 桌面或 WPS 实机打开抽检；导出文件已经通过 LibreOffice 实际渲染和 OOXML／PDF 坐标核验。
- 自动裁剪仅覆盖上述可测边界；账号、历史、云端、人工裁剪、HEIC、任意透视修复、收费均不在 v0.1。
