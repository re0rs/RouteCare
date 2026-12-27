# RouteCare 测试索引

在项目根目录运行 `npm test`。浏览器测试使用本机 Edge 或 Chromium，可用 `ROUTECARE_BROWSER` 指定可执行文件。离线回归时不设置 `ROUTECARE_LIVE_URL`。具体命令、退出码和覆盖范围见[回归清单](REGRESSION.md)。

## 测试范围

| 测试组 | 层级与验证目标 | 入口 |
| --- | --- | --- |
| 对话和模型 | 单元、集成。核对环境配置、工作流选择、上下文更新和无效回答 | [agent](../test/agent.test.mjs)、[model-client](../test/model-client.test.mjs) |
| 路线与会合 | 单元、集成。用可复算的行程检查接续、约束、会合公平性和充电可达性 | [journey](../test/journey.test.mjs)、[meeting-evaluation](../test/meeting-evaluation.test.mjs)、[mission](../test/mission.test.mjs) |
| 地图 | 接口、浏览器。核对代理响应、定位缓存、覆盖物、选点及降级 | [sdk-map](../test/sdk-map.test.mjs) |
| 规划与恢复 | 集成、端到端。真实浏览器、HTTP 服务和临时 SQLite，检查偏好变更和进程中断后恢复 | [mission-http](../test/mission-http.test.mjs)、[walk](../test/walk.test.mjs) |

高德与模型使用本地回包，便于控制误差、权限与响应顺序。[fixtures.js](../test/fixtures.js) 是辅助文件。应用内部接口通过真实序列化和界面断言验证，尚无独立的机器可校验契约。当前用例不能证明线上模型理解能力或外部服务的实际返回格式。

## 本轮新增验证点

需求来自[路线规划设计](route-planning.md)第 3–5 节、[产品规格](../SPEC.md)第 7 节和[前端验收](../FRONTEND-SPEC.md)第 9 节。下列编号可直接在测试文件搜索。状态以[最近一次回归](REGRESSION.md)为准。

| 编号 | 输入与可观察结果 | 位置 |
| --- | --- | --- |
| TEST-RTE-001 | 取出发日预报，绕行恰好多 10 分钟可保留，多 11 分钟排除 | journey |
| TEST-RTE-002 | 避开阶梯区分经过、资料不足、核实避开，连续设施只标一次 | journey |
| TEST-RTE-003 | 少换乘不引入出租车，仅地铁时排除普通公交 | journey |
| TEST-RTE-004 | 两段各 8 分钟步行，只有有时长的明确休息才中断累计 | journey |
| TEST-RTE-005 | 23:45 出发，步行 8 分钟并停留 21 分钟，后程查询次日 00:14 | journey |
| TEST-RTE-006 | 900 米接驳缺少有效时长时不能满足 8 分钟上限。480 秒通过，481 秒冲突 | journey |
| TEST-RTE-007 | 换乘次数未知，无法确认零换乘 | journey |
| TEST-RTE-008 | 空数组不能覆盖 900 米明细，也不能证明没有阶梯 | journey |
| TEST-RTE-009 | 汇总少于步行明细超过 1 米，保留明细下界并提示数据不完整 | journey |
| TEST-RTE-010 | 12 条候选截断到 10 条，保留最快与唯一无阶梯的路线并标记截断 | journey |
| TEST-MAP-001 | 配置缺失、Key 不匹配、方法或路径不支持，在本地拒绝 | sdk-map |
| TEST-MAP-002 | 上游连接和响应异常均返回 502，隐藏原文。空响应可正常结束 | sdk-map |
| TEST-E2E-001 | 对话规划后从 39 分钟切换为 26 分钟，排除超限和耗时异常的候选。检查 320、390、946 像素宽度 | mission-http |

## 未验证的边界

本轮 13 个新增验证点属于必需回归。未发现需要合并或清理的重复、过时用例。以下两组需单独联调。

- 高德 SDK 的真实鉴权、坐标转换和地点详情有可选测试，本轮未启用。真实高德数据和模型端到端组合缺少稳定的自动验收。
- 原生导航、微信内浏览器和真机帧率需要设备验证。无头浏览器的帧间隔只用于比较本机回归。
