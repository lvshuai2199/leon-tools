# LeonTools

个人小工具 monorepo（脚本、托盘、扩展、机器人辅助）。

相关仓库：

| 仓库 | 说明 |
|------|------|
| [lvshuai2199/leon-notes](https://github.com/lvshuai2199/leon-notes) | 个人笔记 |
| [lvshuai2199/ai-usage-widget](https://github.com/lvshuai2199/ai-usage-widget) | AI 用量挂件与插件宿主（已独立） |
| [lvshuai2199/personal-server](https://github.com/lvshuai2199/personal-server) | LeonPro 个人服务器（已独立） |

## 顶层目录

| 目录 | 说明 |
|------|------|
| `agents_balance_get/` | 模型/Agent 余额查询脚本（`ds_get.py`） |
| `can_tester_linux/` | Linux CAN 测试工具 |
| `edge-start-hub/` | Edge 起始页扩展 |
| `leonpro-dev-hub/` | LeonPro 本地开发托盘/入口 |
| `local-git/` | 本地 Git 辅助 |
| `stm32-servo/` | STM32 舵机固件与上位机 |
| `robot/` | 机器人相关（不拆散） |
| `robot/aubo/` | AUBO 轻量示例源码（大体积官方 SDK 与压缩包已归档至 `D:\文件内容汇总\03-遨博与第三方SDK\AUBO-SDK与示例包`） |
| `robot/elite_script_send/` | Elite 脚本下发 |
| `robot/urdf-server/` | 本地 URDF 预览 |
| `robot/多层排布/` | V 型坡口多层多道排道计算脚本 |
| `doc-tools/` | 文档导出脚本（改路径后运行） |
| `archive/` | 历史归档（原 `history/`，只读；大 zip 暂留） |

根目录 `.venv/` 仅本机 Python 环境，**不提交**。打包产物 `build/`、`dist/`、`*.exe` 也不进 git；运行拷贝放 Softs。

## doc-tools

文档导出类脚本都放这个目录。以后新增同类工具，放这里并在下表补一行。

| 脚本 | 说明 |
|------|------|
| `md2docx.py` | Markdown 导出 Word。改顶部 `MD_PATH`（`DOCX_PATH` 可空），双击 `启动.bat` |

## Softs 对应（本机 DESKTOP）

| 源码路径 | Softs 运行目录 |
|----------|----------------|
| `agents_balance_get/` | 无独立 Softs |
| `leonpro-dev-hub/` | 无独立 Softs（`D:\Softs\leonpro-local` 是完整本地栈，不是本托盘） |
| `stm32-servo/` | `D:\Softs\Servo` |
| `robot/aubo/` | 无独立 Softs（大体积官方 SDK 归档于 `D:\文件内容汇总\03-遨博与第三方SDK\AUBO-SDK与示例包`） |
| `robot/elite_script_send/` | `D:\Softs\elite-script-send` |
| `robot/多层排布/` | 无独立 Softs |
| `can_tester_linux/` | 无 Windows Softs（Linux 部署） |
| `edge-start-hub/` | 浏览器扩展，无 Softs |
| `local-git/` | 无独立 Softs |
| `robot/urdf-server/` | 本地预览，无 Softs |
| `doc-tools/` | 无独立 Softs（改 `md2docx.py` 顶部路径后双击 `启动.bat`） |

整理约定：不改各工具业务逻辑；`archive/` 内删除需帅吕点头；push 另说。
