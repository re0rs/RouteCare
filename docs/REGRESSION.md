# RouteCare 回归清单

从仓库根目录执行。校验点、外部依赖和未测范围见[测试索引](TESTS.md)。执行时使用 Node 测试环境，不启用 `ROUTECARE_LIVE_URL`，也不传入个人模型配置。测试进程使用本地服务和临时数据库。

## 选择测试范围

| 变更范围 | 下游和复跑规则 | 关联校验点 |
| --- | --- | --- |
| `directions.mjs`、`intent.mjs`、`journey.mjs` | 影响对话、会合评估和规划。先跑业务组，再跑全量检查任务持久化和界面 | TEST-RTE-001 至 TEST-RTE-010，TEST-E2E-001 |
| `model-client.mjs`、`conversation.mjs`、`meeting-evaluation.mjs`、`agents.mjs` | 业务组覆盖 Agent 和会合。若请求、结果或偏好变化，跑全量验证任务与页面 | TEST-E2E-001 |
| `amap.mjs`、`tasks.mjs`、`server.mjs` | 跑全量，包含 HTTP、进程恢复和浏览器 | TEST-E2E-001 |
| `map-service.mjs`、地图组件 | 先跑地图组。涉及服务端、地图交互或选中方案时再跑全量 | TEST-MAP-001、TEST-MAP-002 |
| `web/journey-view.js`、`journey-summary.js`、`mission.js`、`route-editor.js` 和样式 | 经规划面板进入 `web/app.js`，跑地图组和全量 | TEST-E2E-001 |

依赖依据为静态导入及实际 HTTP 与浏览器用例。模块调整后可重新扫描导入关系。

```powershell
rg -n 'from .\./(agents|directions|journey|amap|intent|model-client|conversation|meeting-evaluation|tasks|journey-view|journey-summary|route-editor|mission|planner|map-service)\.' -g '*.mjs' -g '*.js' -g '!test/**' -g '!temp_skill/**' -g '!node_modules/**'
```

## 复跑命令

```powershell
# 业务组
node --test --test-timeout=180000 test/agent.test.mjs test/meeting-evaluation.test.mjs test/mission.test.mjs test/model-client.test.mjs test/journey.test.mjs

# 地图组
node --test --test-timeout=180000 test/sdk-map.test.mjs

# 全量，含浏览器和覆盖率门槛
node --test --test-timeout=180000 --experimental-test-coverage --test-coverage-include="*.mjs" --test-coverage-exclude="test/**" --test-coverage-lines=80 --test-coverage-branches=80 --test-coverage-functions=80
```

## 2026-12-27 本地验证

基于 `77da253` 的未提交工作区，Node 24.11，Playwright Core 1.66.1，使用无头 Edge。基线工作区全量 69 项通过。没有单独检出或验证该提交。

- 新增异常输入后，`node --test --test-timeout=180000 test/journey.test.mjs` 两轮退出码为 1，分别复现 TEST-RTE-006、008 和 TEST-RTE-009。修正后在最终 18 项路线测试中通过，退出码为 0。
- 业务组 59 项，地图组 15 项，退出码均为 0。地图组在全量中再次执行，各组结果不可累加。
- 最终全量 82 项通过，失败、跳过、取消均为 0，退出码为 0，用时 49.45 秒。Node 将辅助文件 `test/fixtures.js` 单列为一项。13 个新增验证点全部覆盖。
- 覆盖率报告按行、分支、函数依次为 95.55%、89.25%、95.61%。`journey.mjs` 为 99.57%、91.74%、97.67%。三项总门槛各 80%。报告仅统计 Node 收集到的 8 个业务模块，未包含浏览器脚本及子进程中的 `server.mjs`、`tasks.mjs`、`amap.mjs`。
- 42 个 JavaScript 文件逐一运行 `node --check`，并执行 `git diff --check` 和 `git diff --cached --check`，退出码均为 0。项目未定义独立的 Web 构建、类型检查或 lint 命令。
