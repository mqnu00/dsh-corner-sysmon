# dsh-corner-sysmon

DeepSeek Harness Web 插件：在对话底部状态栏（`conversation.composer.dock`）最右端、内置上下文百分比之后，显示 CPU 与内存占用。

- **默认视图**：`CPU 12%` 与 `内存 46%` 两个小按钮，排在底部状态行右侧。
- **点 CPU**：向上展开面板，显示 CPU 总体占用、功率（Intel RAPL package 平均功率）、温度（含传感器来源）和每核占用条。
- **点内存**：向上展开面板，显示已用（含百分比）、缓存、空闲、可用以及交换空间（swap）。
- **同步间隔**：默认 5 秒；在 **设置 → 系统监控** 中可以改为 1–60 秒，保存后已打开的页面立即生效。设置保存在当前浏览器的 `localStorage`。
- **只读本机数据**：Linux 上读取 `/proc/stat`、`/proc/meminfo`、`/sys/class/hwmon` 与 `/sys/class/thermal`；其他平台退化为 Node 的 `os` 模块（温度显示 `—`）。不联网、不写文件、不启动子进程。

## 安装

在已安装 dsh 的环境里，用插件管理器把本目录作为 bundle 安装：

```text
plugin_manager install_bundle /path/to/dsh-corner-sysmon
```

或命令行：

```bash
git clone https://github.com/mqnu00/dsh-corner-sysmon.git
dsh plugin --profile web add link:"$(pwd)/dsh-corner-sysmon"
```

安装后刷新 Web 页面。新会话或已有会话的底部状态栏右端即出现 `CPU … 内存 …`；
**设置 → 系统监控** 中可改同步间隔。

CPU 功率需要让 DSH 的普通用户能读 RAPL 的 `energy_uj`；不带这个权限时其余指标正常、功率显示 `—`。规则和安装步骤见下面的「CPU 功率的读取权限」。

## 数据口径

| 项目 | 来源 | 说明 |
| --- | --- | --- |
| CPU 总占用 | `/proc/stat` 的 `cpu` 行 | 相邻两次快照之间的忙碌占比，首次采样用 120 ms 窗口 |
| 每核占用 | `/proc/stat` 的 `cpuN` 行 | 同上，按核心编号分别计算 |
| CPU 温度 | `hwmon`（coretemp / k10temp / zenpower 等）与 `thermal_zone` | 优先 CPU 相关传感器，取最高读数；无传感器时显示 `—` |
| CPU 功率 | `/sys/class/powercap/intel-rapl:*` 的 `energy_uj`（仅 `package-*` 域） | 相邻两次快照的能量差除以实际经过的单调时间，多个 package 求和；没有 RAPL、无权限或采样中分别显示对应提示 |
| 内存 | `/proc/meminfo` | `缓存 = Buffers + Cached + SReclaimable`，`已用 = MemTotal - MemFree - 缓存`，与 `free` 口径一致；`可用` 为 `MemAvailable` |
| Swap | `/proc/meminfo` | 已用 = `SwapTotal - SwapFree`；未启用时显示“未启用” |

### CPU 功率的读取权限

Intel RAPL 的 `energy_uj` 默认是 `0400 root`，DSH 以普通用户运行时读不到。需要添加一条 udev 规则，在 powercap 设备出现时把它改成所有用户只读（仓库里自带该文件）：

```bash
sudo install -m 644 scripts/99-dsh-corner-sysmon-rapl.rules /etc/udev/rules.d/
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=powercap
```

规则内容：

```text
SUBSYSTEM=="powercap", ACTION=="add|change", TEST=="energy_uj", RUN+="/bin/chmod a+r /sys$devpath/energy_uj"
```

插件自身不提权、不调用 `sudo`。没有这条规则或传感器不可读时，功率显示 `—`，面板中提示「无权限读取功率传感器」，其余指标照常工作。

快照由宿主半通过认证的 Connection RPC `POST /api/dsh-corner-sysmon/snapshot` 提供；同名请求在 400 ms 内复用缓存，避免多标签页同时轮询时产生抖动。

## 开发与测试

```bash
node --check index.js client.js lib/sysinfo.js
node --test test/*.test.mjs
```

## 已知限制

- 温度、每核与功率数据需要 Linux 的 `/proc`、`/sys`；Windows / macOS 上只有 CPU 总占用与内存。
- 这里的功率是 **CPU package 功耗**（RAPL `package-*` 域，包含核心与片上非核心部分），不是整机功耗；整机功耗需要外部计量插座或硬件传感器。
- 同步间隔存在浏览器 `localStorage`，不跨浏览器、不随 profile 同步。
- 面板为固定定位并通过 `createPortal` 挂到 `document.body`，这是底部状态栏所在粘性 composer 的层叠要求。
