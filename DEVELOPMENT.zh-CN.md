# WARC Viewer 开发与发布

## 当前版本与兼容范围

v0.2.0 的正式扩展 ID 为 `timozhou.warc-viewer`。编辑器 ID 为 `warcViewer.archive` 和 `warcViewer.jsonl`。WARC 保持默认打开。四种 JSONL 文件的 `priority` 为 `option`，只提供手动选择和右键命令。

扩展清单的 `engines.vscode` 为 `^1.101.0`，与锁定的 `@types/vscode@1.101.0` 配套。VS Code 1.101.0 和 1.102.0 的 Windows 版内置 Node.js 22.15.1，1.103.1 内置 22.17.0。已核对内置 SQLite 和 gzip 校验函数。更早的 1.100 系列使用 Node.js 20，缺少本扩展使用的 `node:sqlite`。如果需要继续下调版本，应先替换存储方案并复测大文件。用户单独安装系统 Node.js 不会改变扩展宿主运行时。

## 开发环境

安装 Node.js 22.14 或更新版本，推荐 Node.js 24 LTS。开发和打包需要 npm。插件在 VS Code 自带的 Node.js 中运行。除可选的交叉校验外，用户环境无需安装 Python。

在工程根目录执行以下命令。`npm ci` 使用随工程提供的锁文件。

```sh
npm ci
npm test
npm run package
```

按 F5 启动独立扩展宿主，在命令面板执行 `WARC Viewer: Open Sample Archive`。`npm run watch` 持续编译，`npm run sample` 从自制文本重新生成示例。图标源文件保存在 `media/icon.svg`，发布时只使用已经生成的 PNG。

### 扩展宿主集成测试

把 `VSCODE_EXECUTABLE` 设为本机 VS Code 可执行文件的实际路径。在 Windows 上请指向 `Code.exe`。下面是 PowerShell 示例。

```powershell
$env:VSCODE_EXECUTABLE = 'C:\Program Files\Microsoft VS Code\Code.exe'
npm run build
npm run test:host
```

测试在 `.test/host` 中使用新建的用户数据和扩展目录，验证 WARC 两栏与三栏、独立 JSONL 示例、四种文件的命令打开、普通 JSONL 仍用原编辑器以及自选 gzip 默认关联。最后一项只更新隔离配置并在结束时还原。可通过 `WARC_TEST_EXTENSION` 指向安装后的扩展目录，以复测 VSIX 的实际内容。

### 可选的真实样本交叉校验

对按条独立压缩的 WARC.GZ 或普通 WARC，可以用 Python 的 `warcio` 对照记录 ID、类型、URL、HTTP 响应状态、内容长度、文件偏移量和正文 SHA-256。该脚本只访问指定文件。建议在 Python 虚拟环境中运行。

```sh
python -m pip install warcio==1.8.2
python scripts/verify-archive.py example.warc.gz
```

测试中的演示内容均为自制数据。请勿将用户归档、清洗结果或缓存数据库加入公开版本。

## 目录与数据流

| 位置 | 作用 |
| --- | --- |
| `src/extension.ts` | 注册只读自定义编辑器和命令。打开工作区主机上的文件选择器并处理保存请求。 |
| `src/jsonEditor.ts`、`src/hostUtils.ts` | 连接 JSONL 只读编辑器，管理工作线程、内容安全策略和文件选择器。 |
| `src/jsonWorker.ts`、`src/jsonIndex.ts`、`src/jsonBlocks.ts` | UTF-8 逐行扫描、元数据索引、分块读写、查询取消及原文导出。 |
| `src/jsonTypes.ts`、`src/jsonFields.ts`、`src/jsonFormat.ts` | 校验筛选范围、识别嵌套字段、保留 JSON 原始数字格式。 |
| `src/jsonViewer.ts`、`src/jsonDetail.ts`、`src/jsonColumns.ts` | 浏览数据集、选择列、切换详情与正文。 |
| `src/worker.ts` | 在工作线程中调度扫描、暂停、查询、分析文件关联和导出。 |
| `src/input.ts`、`src/warc.ts` | 读取物理压缩段、校验 gzip 校验和并按 WARC Content-Length 划分记录。 |
| `src/storage.ts` | 工作区主机上的 SQLite 元数据索引、分页、查询、缓存失效和临时关联表。 |
| `src/payload.ts`、`src/analysis.ts` | 按位置读取正文，处理 HTTP 传输与内容编码，按自定义路径读取分析字段。 |
| `src/viewer.ts`、`src/inspector.ts`、`src/ui.ts` | 记录表格、预览面板和离线阅读视图。 |
| `src/mapping.ts`、`src/labels.ts`、`src/diff.ts` | 字段表单、界面文案和有上限的行级差异算法。 |
| `tests/` | 解析、索引、导出、工作线程、完整性和扩展宿主测试。 |

WARC 阅读使用两个位置。`offset` 表示原文件中的字节位置。对于 gzip，它指向压缩成员开头。`innerOffset` 表示记录起点相对成员解压后开头的位置。普通 WARC 的成员内位置恒为零。若要改变索引表结构，请同时更新 `src/storage.ts` 中的 `CACHE_VERSION`。

独立 JSONL 使用原文件行号和连续有效记录编号。普通文件按字节位置读取。压缩文件按照 1 MiB 逻辑块压缩写入临时 SQLite 数据库，并保留最近 8 个块的内存缓存。关闭窗口后释放，与持久化 WARC 缓存无关。新关键词搜索会遍历原始有效行，导出另行按提交时的筛选条件读取，临时文件全部写完后再替换输出目标。导出以 LF 换行，首行 UTF-8 BOM、行尾 CRLF 不会原样保留。

## 更新市场版本

当前条目为 [timozhou.warc-viewer](https://marketplace.visualstudio.com/items?itemName=timozhou.warc-viewer)。运行 `npm run release -- timozhou`，在[原发布者管理页](https://marketplace.visualstudio.com/manage/publishers/timozhou)选择 WARC Viewer 的更新入口，上传新版本。公开包仅包含编译产物、声明、文档和示例。请保留源码 ZIP 作为维护副本。

## 通用打包与首次发布流程

`warc-viewer-dev` 是本地测试标识。它不代表一个已验证的发布者。以实际 Marketplace 发布者 ID 替换下方的 `YOUR-PUBLISHER-ID`，不要使用发布者显示名称。

```sh
npm run release -- YOUR-PUBLISHER-ID
```

此命令先执行自动化测试，再把真实发布者写入临时清单，用微软官方 `@vscode/vsce` 生成绑定该 ID 的 VSIX，并输出 SHA-256。它不会更改源码中的开发标识，也不会上传或要求令牌。正式 VSIX 的文件名类似 `YOUR-PUBLISHER-ID.warc-viewer-0.2.0.vsix`。

1. 用有发布权限的账号打开 [Marketplace 发布者管理页](https://marketplace.visualstudio.com/manage/publishers/)。已拥有发布者时选择该发布者。第一次创建发布者时请慎重确定永久 ID。
2. 首次发布选择 **New extension → Visual Studio Code**，上传正式 VSIX。确认其发布者、名称、版本、免费使用许可和说明后提交。不要上传本地测试包或源码压缩包。
3. 等待平台验证。确认公开页面能以未登录状态访问，且扩展搜索 `@id:YOUR-PUBLISHER-ID.warc-viewer` 能找到对应版本，再视为正式上线。
4. 更新时保留扩展名和发布者 ID，递增 `package.json` 与锁文件中的版本并更新 `CHANGELOG.md`，重新打包后在原条目提交新版本。
5. 本地包使用不同的扩展 ID。切换到市场版时先卸载测试版，避免重复的命令和编辑器关联。

首次发布和更新均可在浏览器管理页完成，无需向聊天窗口发送密码或终端凭据。可参考微软的 [发布扩展说明](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)、[自定义编辑器 API](https://code.visualstudio.com/api/extension-guides/custom-editors) 和 [远程扩展架构](https://code.visualstudio.com/api/advanced-topics/remote-extensions)。压缩约定见 [WARC 1.1 附录 D](https://iipc.github.io/warc-specifications/specifications/warc-format/warc-1.1/#annex-d-informative-compression-recommendations)。

## 发布前人工复测

- 在深色和浅色主题下打开自带示例，检查空正文、零值、按行差异和筛选。
- Remote SSH 环境中把扩展安装到远端，打开远程归档，确认工作区主机上生成缓存，保存目标也在远端。
- 换用一条真实清洗结果，核对 ID 匹配、字段值和导出内容。保存的 HTML 可能包含归档中的活动内容，请以文本方式检查。
- 上架前预览说明、许可和清单。发布者或扩展名称是否可用，最终以 Marketplace 校验结果为准。
