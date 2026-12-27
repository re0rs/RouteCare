# 高德开放平台能力与 RouteCare 选型

调研日期 2026-12-23。范围为中国大陆行程场景、高德开放平台公开开发目录、产品族和公开接入文档。账号已购权益、合作方接口、区域覆盖率和实际返回值须用项目账号验证。高德地图 App 中可见的功能，不能据此推定第三方拥有相同的数据接口。[开发总目录](https://lbs.amap.com/api) · [Web 服务目录](https://lbs.amap.com/api/webservice/summary)

**2026-12-27 路线专项复核**　[接口实测与当前代码覆盖](docs/route-planning.md) 对照了多程、公共交通少步行、室内算路、天气、交通事件及历史事故率。专项复核单列已接入、账号可调用和仍需授权的数据。

## 平台全景

| 能力族 | 官方公开能力及载体 | 对路克的用途与边界 |
|---|---|---|
| 地图展示 | JS API 2.0、Android / iOS / HarmonyOS 地图 SDK、轻量版 SDK、Flutter 插件、移动地图组件、静态地图、地铁图、室内及 3D 地图、地形、世界地图 | 首版地图只画当前路线、停靠顺序、选中点。境外覆盖及条款另行确认。[地图文档](https://lbs.amap.com/api/javascript-api-v2/summary) |
| 搜索与地址 | 输入提示、关键词、周边、多边形、按 ID 查详情、地理及逆地理编码、行政区划、地址服务 | 解析起终点、消解同名地点、检索充电站和景点、确认可驾车入口。搜索有分页与返回上限。[地点搜索 2.0](https://lbs.amap.com/api/webservice/guide/api-advanced/newpoisearch) |
| 定位与坐标 | 浏览器及移动定位、IP 粗定位、硬件基站/Wi-Fi 定位、坐标转换、地理围栏 | 用户点“我的位置”或“开始记录”才请求定位。IP 仅帮助选城市。记录坐标来源，卫星定位原始坐标按需转高德坐标，一次转换。[Web 服务目录](https://lbs.amap.com/api/webservice/summary) |
| 路线与通行成本 | 驾车、步行、公交、骑行、两轮电动车、距离测量；驾车支持多策略、途经点、车辆类型、部分通行限制及费用 | 驾车线串起各站，步行段连接停车处与拍摄点。纯电汽车走驾车接口。途经点数量、返回字段及策略按该接口核对。[路径规划 2.0](https://lbs.amap.com/api/webservice/guide/api/newroute) |
| 交通与出发时间 | 路况、交通事件、公交线路和站点、高级路径规划；未来七天驾车规划列在企业高级服务中 | 当前估时记录查询时刻。指定未来出发时间时，取得对应权益才能显示基于未来交通的预测。[高级路径规划](https://lbs.amap.com/api/webservice/guide/api-advanced/advanced-path) |
| 天气 | 按行政区查询实况与预报，高精度或更深度天气另询 | 给户外站点加区域天气提示。拍摄点能见度、落日方向、当时光照需要各自的数据依据。[天气查询](https://lbs.amap.com/api/webservice/guide/api/weatherinfo) |
| 导航与唤起 | 原生导航 SDK 提供导航、播报、重算和界面定制；Web URI、手机版 URI 可接续到高德 | 首版逐站唤起。Web 路线 URI 最多一个驾车途经点，部分内置浏览器限制唤端。[Web URI 参数](https://lbs.amap.com/api/uri-api/guide/travel/route) · [原生导航](https://lbs.amap.com/api/android-navi-sdk/summary/) |
| AI 与行程导入 | MCP 提供搜索、编码、天气、路线、导航、打车及生成专属地图。另有官方 CLI、Skill 市场、高德千舆与空间智能方案 | 专属地图接收行程名称、每日描述和途经点，返回唤端链接。适合用户主动将行程带入高德。导入后的实际导航由高德重新算路。[MCP 能力](https://lbs.amap.com/api/mcp-server/summary) · [行程导入示例](https://lbs.amap.com/api/mcp-server/application-case/travel-planning-case) |
| 轨迹与围栏 | 猎鹰 SDK / Web 服务支持轨迹上传、管理、查询和围栏，另有驾车轨迹纠偏 | 手机网页首版以前台自动采样、断点续录和手动打卡实现。跨应用连续采集须另验原生记录端及后台权限。[猎鹰服务](https://lbs.amap.com/api/track/summary/) |
| 空间数据与专题图 | GeoHUB 数据管理、空间检索和样式，自定义地图、Loca 可视化、云图服务、企业智图 | 可叠加有授权的摄影点和地方文化资料。各产品开通状态、上传权限和额度单独核验。[GeoHUB](https://lbs.amap.com/product/geohub) · [开发目录](https://lbs.amap.com/api) |
| 小程序与工具 | 微信小程序位置服务插件；高德地图小程序及其开放 API；地图名片、生成器、坐标拾取、模型转换 | 微信插件提供地址、POI 和天气。若以后选微信要使用对应地图组件，并独立验证导航接续。高德端小程序属于另一个运行环境。[微信插件](https://lbs.amap.com/api/wx/summary/) · [开发目录](https://lbs.amap.com/api) |
| 行业与设备 | 货车规划/导航、物流和调度、派单、出行及智慧交通；可穿戴、智能眼镜、两轮车、AIoT；零售、到店、外勤、营销等方案 | 面向对应行业选购。未来若接车机、投屏或运营商数据，需取得相应书面授权。[开发目录及解决方案](https://lbs.amap.com/api) · [服务协议 §3](https://lbs.amap.com/home/terms/) |

## 首版接口对照

| 路克动作 | 高德接入点 | 需要验证或自行实现的部分 |
|---|---|---|
| 输入“从杭州西站出发” | 输入提示 → 选定 POI；地址可用地理编码 | 同名候选列城市与区县。用户选定前不生成路线。[Web 服务目录](https://lbs.amap.com/api/webservice/summary) |
| 画出驾车方案并比较 | Web 服务 `/v5/direction/driving`，纯电 `cartype=1`，插混 `cartype=2`；按需请求 `show_fields=cost,polyline` | 文档写明默认支持 1 个有序途经点、最大 16 个；以账号实测为准。多站可按相邻站分段算路，应用维护停留时间。[路径规划 2.0](https://lbs.amap.com/api/webservice/guide/api/newroute) |
| 安排混合交通 | 在 `/v5/direction/` 下按段选择 `walking`、`bicycling`、`electrobike` 或 `transit/integrated` | 公交核对起终点城市及接续，步行/骑行按各端范围验通；不支持的交通由用户补充。多日排序、住宿衔接、营业时段和总体时间预算由路克处理。[路径规划 2.0](https://lbs.amap.com/api/webservice/guide/api/newroute) |
| 找顺路充电站或人文地点 | `/v5/place/around`、`/v5/place/polygon`，也可用 `text`、`detail` | 对本次路线分段检索，地点 ID 去重，入选前重新算绕行。普通 POI 可确认有地点记录，枪数、接口制式、功率、电价、开放对象和排队需单独核实。[地点搜索 2.0](https://lbs.amap.com/api/webservice/guide/api-advanced/newpoisearch) |
| 判断去哪里停车、还能否参观 | POI 可选字段 `navi`、`business`、`photos`；如有返回则利用入口、营业时间，按权益展示 | 景区入口不必然允许机动车进入；优先核实停车点及最后步行段。评分只有部分类型返回，POI 图片也不构成机位或现场状态证明。[地点字段](https://lbs.amap.com/api/webservice/guide/api-advanced/newpoisearch) |
| 看全程或马上出发 | JS API 图层、标记和折线；MCP 专属地图；Web URI `https://uri.amap.com/navigation` | 看全程用专属地图，去下一站用单段 URI；无 App 或唤端受限时留在 H5 查路线。两种接续都需真机验证。[JS API](https://lbs.amap.com/api/javascript-api-v2/summary) · [MCP](https://lbs.amap.com/api/mcp-server/summary) · [URI](https://lbs.amap.com/api/uri-api/guide/travel/route) |

## 接入前验证单

| 对象 | 验证动作 | 应交付的结论 |
|---|---|---|
| 开发者权益 | 核对主体和用途、技术服务许可、搜索/算路/MCP 的开通状态，分别记录可用接口、月配额、QPS 和超额价格 | 按一次规划的实际请求数估成本。计入候选重算、用户编辑和失败重试；每个服务组单独计费。以账号控制台和合同为准。[定价](https://lbs.amap.com/upgrade) · [流量限制说明](https://lbs.amap.com/api/webservice/guide/tools/flowlevel) |
| 站点与道路 | 在试点走廊抽查同名站、高速对向站、园区内站、缺入口的站；逐项核实访问方向、接口兼容性和数据来源 | 每个字段注明来源和查询时间。实时空枪如为上线条件，须取得授权且约定新鲜度，数据超时显示未知。 |
| 真机接续 | iOS、Android 普通浏览器和微信内置浏览器分别测试，有/无高德 App 各测一次 | 记录专属地图是否保留顺序，单段能否导航，唤起失败能否看 H5 或复制地址。 |
| 数据使用 | 核对服务协议 §3.1–3.5、§7.3 与具体产品条款。明确地图标识、POI 引用保存、结果向第三方模型传输等使用范围 | 书面确认前，以本次使用中展示与计算为边界；自有笔记、照片和偏好单独保存。高德内容用于训练、车载集成及投屏另需书面许可。[服务协议](https://lbs.amap.com/home/terms/) |
| 密钥与监控 | 建立 Web JS、后端 Web 服务等对应类型的 Key；JS 安全密钥由服务端代理持有；按产品配置来源/IP 限制 | 浏览器中无后端 Key 或 JS 安全密钥。指标按接口记录成功率、错误码、配额和耗时，日志不记录精确轨迹和原始响应。[JS 安全密钥](https://lbs.amap.com/api/javascript-api-v2/guide/abc/jscode) |
