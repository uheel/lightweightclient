# rd.igoodlife.com 告警场景逻辑与规则完整指南

> 采集时间：2026-12-20，基于 `rd.igoodlife.com`（智慧康养管理平台 V3.7.76）实时只读排查，结合 [site-analysis.md](site-analysis.md) 实机通信日志与固件实测结论整理。
>
> **目标**：彻底掌握平台所有雷达/设备的场景数据结构、条件属性字典、聚合与表达式语义、动作与互斥约束、告警事件类型 ID 及各型号固件限制，让客户端在单设备配置、批量场景、一键快配中**彻底摆脱平台场景模板依赖**，自主合成并自由编排任意自定义告警。

---

## 1. 场景对象数据结构（平台 API ⇄ 设备协议）

平台保存/下发设备场景的接口为 `POST /api/device-scene/scene`：

```json
{
  "sn": "设备SN",
  "scenes": [ /* 完整场景列表：整体覆盖，列表里没有的场景会被删除 */ ],
  "saveOnly": false,
  "clear": true
}
```

### 1.1 `Scene` 顶层字段（camelCase，平台下发时转为 `scene_config` snake_case）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `string?` | 已有场景保留原 `id`；新增场景不传 `id`，由平台分配 |
| `sceneName` | `string` | 场景名称（同设备按名称合并/覆盖，建议唯一） |
| `isDisabled` | `boolean` | 平台保存有效场景时固定写 `false`（模板里常存 `true`，下发前必须置 `false`） |
| `conditionType` | `"conditions" \| "expression" \| "timeout"` | 3 种条件模式：**条件配置** / **条件表达式** / **延迟触发表达式** |
| `conditionName` | `string?` | 可选的条件备注名 |
| `relation` | `"&" \| "|"` | 仅 `conditions` 模式：`"&"` 全部满足，`"|"` 满足任意一个 |
| `maskTime` | `number` | 触发间隔 / 冷却时间（单位：**分钟**，默认 `1`），该时段内不重复触发 |
| `duration` | `number?` | 持续时间开关开启时的持续时间（单位：**分钟**，1～999）。**警告：6 型 AIO 固件不认 `duration`，带了会导致整条 `IOT.settact` 无应答** |
| `conditions` | `SceneCondition[]?` | 仅 `conditionType === "conditions"` |
| `normalExpression` | `string?` | 仅 `conditionType === "expression"`（条件表达式） |
| `interExpression` | `string?` | 仅 `conditionType === "timeout"`（进入表达式，平台字段拼写为 `interExpression`） |
| `exitExpression` | `string?` | 仅 `conditionType === "timeout"`（退出表达式） |
| `timeout` | `number?` | 仅 `conditionType === "timeout"`，超时时间（单位：**秒**） |
| `actions` | `SceneAction[]` | 触发后执行的动作列表 |

> **关键固件限制（实机验证）**：
> 1. **6 型（AIO 雷达）**：支持 `conditions`、`expression`、`timeout`；**禁止携带 `duration` 字段**（带了整批下发不应答）；`sys_duration` 条件实测也不按"持续 N 分钟"生效。持续时长/离床延迟必须使用 `conditionType: "timeout"`（进入/退出表达式 + `timeout` 秒）。
> 2. **13 型（Ultra 跌倒监测终端）**：**固件仅接受 `conditionType: "conditions"`**，列表里只要包含任何 `timeout` 或 `expression` 场景，`set-tact` 立即回 `code 100` 整批拒收。连续停留时长需通过加长 `COUNT` 的 `range`（每秒 1 条，每人最多缓存 **600 条 = 10 分钟**）实现；无法表达"离开区域 N 分钟未回"。
> 3. **15 型（Ultra Plus 跌倒通话监测终端）**：使用与 13 型相同的条件属性字典 `SCENE_CONDITION_ULTRA_FALL`，支持 `Event_auto_trig` / `Service_call_master` / `Service_call_number`（不支持本地音频）；延迟离床/滞留支持 `timeout`。
> 4. **12 型（Ultra 呼吸睡眠监测终端）**：使用 `SCENE_CONDITION_ULTRA`（13 项 `rs_*` 属性），原生提供分钟级 `rs_inbed_duration`（持续在床时长）和 `rs_outbed_duration`（持续离床时长），无需 `timeout` 即可直接表达离床过久与过度睡眠。

---

### 1.2 `SceneCondition` 条件对象（`conditionType === "conditions"`）

```json
{
  "property": "QL_event_area_ID",
  "aggregation": "COUNT",
  "range": "5",
  "operator": ">=",
  "target": "1",
  "countOperator": "==",
  "countTarget": "0"
}
```

| 字段 | 说明 |
|---|---|
| `property` | 条件属性键（按设备型号所属字典确定，见第 2 节） |
| `aggregation` | 聚合方式（字典 `SCENE_AGGREGATION`）：`REAL` 当前值 / `COUNT` 统计 / `AVE` 平均值 / `MAX` 最大值 / `MIN` 最小值 / `SUM` 求和 / `CONS` 取窗口（最大连续窗口） / `P2P` 峰峰值 / `SD` 标准差。**特殊属性**：`sys_time_split`、`Event_key_data`、`Event_sr_data`、`sys_duration` 不填 `aggregation` 和 `range` |
| `range` | 记录窗口（统计最近 N 条记录，下发时转为 `start:0, end:N-1`）。**注意：`COUNT` 聚合的 `range` 必须 ≥ 2**——填 `1` 会被平台转成 `start:0, end:0` 空窗口，6 型 AIO 固件（实测 `0001000560dc81096711`）会因此恒为真、按 `maskTime` 持续误报。也支持切片区间如 `"2~5"`、`"4~14"`（如 12 型离床模板用 `"2~5"`，2 型离床模板用 `"4~14"`） |
| `operator` | 比较符（字典 `SCENE_CONDITION_OPERATOR`）：`>`、`==`、`>=`、`<`、`<=`、`!=` |
| `target` | 目标值。当 `property === "sys_time_split"` 且 `operator === "=="` 时为字符串数组（如 `["22:30-23:30"]` 或跨天 `["22:00-06:00"]`）；`>`/`<` 时为时间字符串如 `"15:00"` |
| `countOperator` / `countTarget` | **仅 `aggregation === "COUNT"` 时生效**。注意语义极易看反：**`countOperator` + `countTarget` 是单条记录的值匹配条件**，而 **`operator` + `target` 是满足该值的记录条数门槛**！例：`property="QL_fall_state", aggregation="COUNT", range="6", countOperator="==", countTarget="5", operator=">=", target="1"` = "最近 6 条姿态记录中，姿态等于 5（跌倒确认）的条数 ≥ 1 条" |
| `slaveId` | 仅 `property === "bt"`（Ultra 系列蓝牙外设事件）时必填，填外设 SN（模板占位符为 `{{device}}`） |

#### 平台模板参数占位符（`/api/scene-parameter-settings`）
- `{{area}}`：人员区域编号（0 起，与 `QL_radar_area` 顺序一致，见第 6 节）
- `{{device}}`：绑定外设 SN（用于 `bt.slaveId` 或 `Event_bt_data.target`）
- `{{hour}}` / `{{min}}`：小时 / 分钟参数

---

### 1.3 `SceneAction` 动作对象与约束

平台提供 4 种动作（字典 `SCENE_ACTION`；12/13 型使用 `SCENE_ACTION_ULTRA`，仅第 1 种）：

| 动作 `name` | `type` | 必填/可选字段 | 适用型号 | 说明与约束 |
|---|---|---|---|---|
| `Event_auto_trig`（上报当前事件） | `"trigger"` | `alertTypeId`（67 种告警事件类型 UUID） | 全部雷达 | 向平台产生告警记录，并触发机构推送（Web/App/微信/护工手表/TTS 语音留言） |
| `Service_call_master`（呼叫管理主机） | `"method"` | 无额外参数 | 6、15、2、1、5 | 实际拨打设备属性 `talk_master_number`（可为主机 SIP 号、手机号或任意 SIP 号）。**与 `Service_play_audiofile` 互斥**，每条场景最多 1 个 |
| `Service_call_number`（呼叫指定号码） | `"method"` | `number`: `"1" \| "2" \| "3"`（或具体号码，≤14 位） | 6、15、2 | 对应设备备用号码 `talk_key1_number`～`talk_key3_number` |
| `Service_play_audiofile`（播放本地音频） | `"method"` | `voiceId`, `audioFileName`, `audioType` (1/2), `audioURL` (OSS id), `audioVol` (50~100) | 6、2（**12/13/15 不支持**） | **与 `Service_call_master` 互斥**；下发前平台先通过 `Service_get_audiofile` 让设备下载 `.wav` |

---

### 1.4 表达式函数库（`expression` / `timeout` 模式）

设备端使用 Python 对表达式求值，变量名通常为 `<属性名>_data`（2 型等旧雷达为 `radar_record_*`）。

| 字典 | 函数列表 | 签名与说明 |
|---|---|---|
| `SCENE_THREE_PARAMS`（3 参） | `MAX`, `MIN`, `AVE`, `P2P`, `SD`, `REAL`, `SUM` | `F(arr, start=0, end=None)`；返回数值，用于与阈值比较，如 `AVE(QL_human_quantity_data, 0, 10) >= 1` |
| `SCENE_FIVE_PARAMS`（5 参） | `CONS`, `COUNT`, `MAX_2D`, `MIN_2D`, `AVE_2D`, `P2P_2D`, `SD_2D`, `REAL_2D`, `SUM_2D` | 1D 统计：`COUNT(arr, op, val, start, end) >= N`、`CONS(arr, op, val, start, end) >= N`；2D 聚合：`MAX_2D(arr, op, val, start, end)` |
| `SCENE_SEVEN_PARAMS`（7 参） | `CONS_2D`, `COUNT_2D` | `COUNT_2D(arr, op, value, count_op, count_value, start=0, end=None)`；**返回布尔值** |

- **2D 函数语义**：6 型的人员姿态（`QL_fall_state_data`）、人员事件（`QL_event_type_data`）、事件区域（`QL_event_area_ID_data`）是 8 个目标各自独立的二维子列表 `[[], [], ..., []]`。**2D 函数对多个子列表分别求值，任意一个子列表满足即返回真**（房间里另一人不会干扰当前目标的久坐/离床判定）。
- **逻辑连接符**：`and`、`or`、`()`，比较符 `>` `<` `>=` `<=` `==` `!=`（在函数参数中须加双引号，如 `">="`）。
- **示例（6 型离床 10 分钟未回超时表达式）**：
  - `conditionType`: `"timeout"`，`timeout`: `600`
  - `interExpression`: `COUNT_2D(QL_event_type_data,"==",4,">=",1,0,5) and COUNT_2D(QL_event_area_ID_data,"==",0,">=",1,0,5)`
  - `exitExpression`: `COUNT_2D(QL_event_type_data,"==",3,">=",1,0,3) and COUNT_2D(QL_event_area_ID_data,"==",0,">=",1,0,3)`
- **示例（6 型某区域久坐 15 分钟超时表达式）**：
  - `conditionType`: `"timeout"`，`timeout`: `900`
  - `interExpression`: `COUNT_2D(QL_event_area_ID_data,"==",2,"==",3,0,3) and COUNT_2D(QL_fall_state_data,"==",3,">=",1,0,5)`
  - `exitExpression`: `COUNT_2D(QL_event_type_data,"==",4,">=",1,0,3) and COUNT_2D(QL_event_area_ID_data,"==",2,">=",1,0,3)`

---

## 2. 全设备型号能力矩阵与条件属性字典

平台共 40 种设备类型，其中 10 种雷达/终端启用了场景配置：

| `deviceType` | 名称 | 条件属性字典 | 动作能力 | 区域设计 | `timeout`/`expression` |
|---|---|---|---|---|---|
| **6** | 生命健康一体化AI终端（AIO雷达） | `SCENE_QL_RADAR`（26 项） | 全部 4 种 | 支持（`QL_radar_area`） | 支持（禁 `duration`） |
| **13** | Ultra - 跌倒监测终端 | `SCENE_CONDITION_ULTRA_FALL`（19 项） | 仅 `Event_auto_trig`（+平台 TTS） | 支持 | **不支持**（`code 100`），仅 `conditions`（≤600 条） |
| **15** | Ultra Plus - 跌倒通话监测终端 | `SCENE_CONDITION_ULTRA_FALL`（19 项） | 上报 + 呼叫主机 + 呼叫指定号码（无音频） | 支持 | 支持 |
| **12** | Ultra - 呼吸睡眠监测终端 | `SCENE_CONDITION_ULTRA`（13 项） | 仅 `Event_auto_trig` | 无区域（床位专用） | 原生分钟时长属性，用 `conditions` 即可 |
| **2** | 呼吸心率监测AI终端 | `SCENE_RESPIRATORY_HEART_RATE_RADAR`（19 项） | 全部 4 种 | 无 | 支持 |
| **1** | 跌倒检测AI终端 | `SCENE_FALL_DETECTION_RADAR`（13 项） | 全部 4 种 | 无 | 支持 |
| **5** | 人体存在监测AI终端 | `SCENE_HUMAN_EXISTS_RADAR`（14 项） | 全部 4 种 | 无 | 支持 |
| **11 / 14 / 16** | Ultra 人数感知 / 移动爱家AIO / SRM呼吸睡眠 | 同所属系列字典 | 按型号 | 按型号 | 按型号 |

### 2.1 AIO 雷达（`deviceType=6`）— `SCENE_QL_RADAR`（26 项）

| 属性键 | 中文名 | 取值与语义 | 维数 |
|---|---|---|---|
| `QL_fall_state` | 人员姿态 | `1` 行走、`2` 疑似跌倒、`3` 坐、`4` 静止、`5` 跌倒确认、`6` 卧（在监护床内卧姿）、`7` 疑似坐地、`8` 确认坐地、`9` 床上坐起、`10` 疑似床上坐起告警、`11` 确认床上坐起告警 | 2D |
| `QL_event_type` | 人员事件 | `0` 无、`1` 进入房间、`2` 离开房间、`3` 进入区域、`4` 离开区域、`5` 进入监护状态、`6` 退出监护状态 | 2D |
| `QL_event_area_ID` | 事件区域ID | 区域编号 `0~15`（255 表示不在任何区域）；仅发生进出事件时更新并保持 | 2D |
| `QL_human_quantity` | 人员数量 | 当前房间人数（整数 `0~8`） | 1D |
| `QL_gather_people` | 人员聚集数量 | 聚集人数（整数） | 1D |
| `QL_heart_rate` | 心率 | 实时心率（次/分钟） | 1D |
| `QL_heart_event` | 心率事件 | 过去 1 分钟心率状态：`0` 正常、`1` 过低、`2` 过高、`3` 未定义（阈值见设备属性 `QL_radar_para_TH`） | 1D |
| `QL_respiratory_rate` | 呼吸率 | 实时呼吸率（次/分钟），`0` 表示无呼吸 | 1D |
| `QL_respiratory_event` | 呼吸事件 | 过去 1 分钟呼吸状态：`0` 正常、`1` 过低、`2` 过高、`3` 呼吸暂停 | 1D |
| `QL_vital_signs` | 生命状态事件 | 过去 10 分钟生命状态：`0` 正常、`3` 疑似猝死 / 生命体征弱 | 1D |
| `QL_sleep_event` | 入睡或清醒状态事件 | `0` 未定义、`1` 浅睡、`2` 深睡、`3` 清醒 | 1D |
| `QL_receive_volume` | 音量大小 | 环境声音强度（约 `1000~50000`） | 1D |
| `QL_X` / `QL_Y` | 人员坐标 X / Y | 相对雷达坐标（分米） | 2D |
| `Event_sr_data` | 语音识别 | 离线语音识别枚举：`1` 救命/别打我/救救我/有人抽烟/打死你/操你妈；`11` 呼叫儿子；`12` 呼叫女儿；`13` 呼叫护工；`14` 呼叫护士（无 aggregation） | 事件 |
| `Event_bt_data` | 蓝牙外设事件上报 | `1` 紧急求助/蓝牙按钮、`11` 呼叫儿子、`12` 呼叫女儿（`REAL`） | 事件 |
| `Event_key_data` | 设备按键事件上报 | `1` 设备物理求助按键（无 aggregation） | 事件 |
| `bond` | NB外设状态上报 | `1` 烟雾/水浸/NB紧急求助触发、`11` 门磁/可燃气触发（`REAL`） | 事件 |
| `bt_scan` | 蓝牙扫描上报 | 蓝牙信标扫描事件 | 事件 |
| `sys_time_split` | 时间范围 | `==` 配合 `["HH:mm-HH:mm"]`（支持跨天如 `["22:00-06:00"]`），或 `>`/`<` `"HH:mm"`（无 aggregation） | 系统 |
| `sys_hour` / `sys_minute` / `sys_second` / `sys_day` / `sys_dayofweek` | 时 / 分 / 秒 / 日 / 星期 | 系统时间分量 | 系统 |
| `sys_duration` | 持续时间 | 单位分钟（实测 6 型固件不当持续时间生效，勿依赖） | 系统 |

### 2.2 Ultra 跌倒 & Ultra Plus（`deviceType=13, 15`）— `SCENE_CONDITION_ULTRA_FALL`（19 项）

| 属性键 | 中文名 | 取值与语义 | 对应 6 型键 |
|---|---|---|---|
| `QL_target_posture` | 人员姿态 | `1` 行走、`2` 疑似跌倒、`3` 坐、`4` 静止、`5` 跌倒确认、`6` 卧、`7` 疑似坐地、`8` 确认坐地告警、`9` 床上坐起、`10` 疑似床上坐起、`11` 确认床上坐起 | `QL_fall_state` |
| `QL_target_event` | 人员事件 | `0` 无、`1` 进入房间、`2` 离开房间、`3` 进入区域、`4` 离开区域、`5` 进入监护状态、`6` 退出监护状态 | `QL_event_type` |
| `QL_event_area` | 人员区域 | 区域 ID `0~15` | `QL_event_area_ID` |
| `QL_target_number` | 人员数量 | `0~8` | `QL_human_quantity` |
| `QL_target_id` | 人员ID | `0~7`（人员消失后重分配，不固定） | — |
| `QL_target_state` | 人员状态 | `0` 可信任状态、`1` 监护状态（单人且在监护床范围） | — |
| `QL_target_X` / `QL_target_Y` / `QL_target_Z` | 人员 X/Y/Z 坐标 | X/Y `-127~127` 分米；Z `-127~127` 厘米 | `QL_X` / `QL_Y` |
| `QL_bh_sign` | 呼吸心率标志位 | `0` 实时呼吸心率、`255` 1 分钟统计结果 | — |
| `QL_breath_rate` | 呼吸率 | 次/分钟 | `QL_respiratory_rate` |
| `QL_heart_rate` | 心率 | 次/分钟 | `QL_heart_rate` |
| `QL_breath_event` | 呼吸事件 | `0` 正常、`1` 过低、`2` 过高、`3` 呼吸暂停 | `QL_respiratory_event` |
| `QL_heart_event` | 心率事件 | `0` 正常、`1` 过低、`2` 过高 | `QL_heart_event` |
| `QL_vital_event` | 生命体征事件 | `0` 正常、`3` 生命体征弱 | `QL_vital_signs` |
| `QL_sleep_state` | 睡眠状态 | `1` 浅睡、`2` 深睡、`3` 清醒 | `QL_sleep_event` |
| `QL_signal_stability` | 信号稳定度 | `1` 差（过去10秒大动作干扰）、`2` 一般、`3` 良好 | — |
| `sys_time_split` | 时间段 | 同 6 型（可跨天，`==["HH:mm-HH:mm"]` 或 `>"15:00"`） | `sys_time_split` |
| `bt` | 蓝牙外设事件 | `1` 触发；需配合 `slaveId`（外设 SN） | `Event_bt_data` |

### 2.3 Ultra 呼吸睡眠（`deviceType=12`）— `SCENE_CONDITION_ULTRA`（13 项）

| 属性键 | 中文名 | 取值与语义 |
|---|---|---|
| `rs_heart_rate` | 心率 | `0~150` 次/分钟 |
| `rs_respiratory_rate` | 呼吸率 | `0~40` 次/分钟 |
| `rs_human_status` | 人体存在状态 | `0` 无人、`1` 有人、`2` 生命体征信号弱 |
| `rs_move_status` | 人体活动状态 | `0` 无人、`1` 静息、`2` 安静、`3` 动作、`4` 持续动作 |
| `rs_min_distance` | 最近目标距离 | 单位 cm |
| `rs_vital_alarm` | 生命体征异常 | `0` 正常、`5` 未检测到生命体征信号、`12` 呼吸率过高、`13` 呼吸率过低 |
| `rs_inbed_duration` | 持续在床时长 | 单位：**分钟** |
| `rs_outbed_duration` | 持续离床时长 | 单位：**分钟** |
| `rs_sleep_status` | 实时睡眠状态 | `1` 清醒、`2` 快速眼动、`3` 浅睡、`4` 深睡、`7` 离床 |
| `sys_time_split` | 时间分割 | 同 6/13 型，支持跨天 |
| `sys_day` / `sys_dayofweek` | 日 / 星期 | 系统日期 |
| `bt` | 蓝牙外设事件 | `1` 触发（配合 `slaveId`） |

### 2.4 经典单功能雷达（`deviceType=2, 1, 5`）

- **`deviceType=2`（`SCENE_RESPIRATORY_HEART_RATE_RADAR`）**：`radar_human_exist`、`radar_human_condition`、`radar_body_motion`、`radar_breath_rate`、`radar_heart_rate`、`radar_breath_depth`、`radar_human_position`，以及 `Event_bt_data`、`Event_key_data`、`bond`、`bt_scan`、`sys_time_split`、`sys_hour/minute/second/day/dayofweek/timstamp/duration`。
  - 典型离床逻辑（4 条件 `&`）：`AVE(radar_human_exist, 4~14) >= 1` + `SUM(radar_human_exist, 3) == 0` + `CONS(radar_human_condition, 60) == 2` + `COUNT(radar_body_motion, 120, >=20) >= 3`。
- **`deviceType=1`（`SCENE_FALL_DETECTION_RADAR`）**：`radar_fall_state`、`radar_human_quantity`、`radar_active_state` + 通用外设与时间属性。
- **`deviceType=5`（`SCENE_HUMAN_EXISTS_RADAR`）**：`XJW_human_exist`、`XJW_exist1_dis`、`XJW_exist1_spd`、`XJW_exist1_ang` + 通用外设与时间属性。

---

## 3. 全部 61 个平台模板分析与缺陷清单

平台共 61 个已启用模板（0 个禁用模板），全部使用 `conditionType: "conditions"`：
- **6 型（AIO）**：34 个
- **13 型（Ultra 跌倒）**：12 个
- **15 型（Ultra Plus）**：5 个
- **12 型（Ultra 呼吸睡眠）**：1 个
- **2 型（呼吸心率）**：9 个

### 为什么必须摆脱平台模板（实测发现的平台模板缺陷）

| 问题类型 | 具体表现 | 无模板合成引擎如何解决 |
|---|---|---|
| **区域 ID 写死出错** | 13 型`离床告警`写死 `area=1`（常为门而非床）；15 型`离床告警`/`马桶久坐`写死 `area=2`；6 型`入床提醒`/`过度睡眠`写死 `area=1`、`淋浴过久`/`呼吸暂停`写死 `area=2` | 始终从设备 `QL_radar_area` / 房间布局动态绑定真实区域编号，允许用户自由指定任意区域 |
| **告警类型绑错** | 6 型`心率过高`模板（#35）误绑了 `呼吸过高` 的 `alertTypeId`（`781f3a27...`）；15 型`马桶久坐`（#3）误绑了 `久坐告警`（`8e661285...`） | 使用核对无误的告警类型 ID 映射表，且允许在自定义编辑器中任意选择全部 67 种告警类型 |
| **仅播语音不告警** | 6 型`久坐提醒`（#38）、`马桶久坐`（#53）模板只有 `Service_play_audiofile` 动作，**不上报平台告警** | 默认包含 `Event_auto_trig` 上报对应告警，音频播报/拨号作为可选附加动作 |
| **时长无效或拒收** | 6 型`过度睡眠`（#21）使用无 `aggregation` 的 `sys_duration >= 570`（6 型固件拒收或无效）；久坐/马桶久坐/淋浴过久模板只查 3～5 条记录，刚坐下 3 秒就触发 | 6/15 型自动编译为设备独立计时的 `timeout`（进入/退出表达式）；13 型自动编译为 `N×60` 条连续窗口（上限 10 分钟）；12 型直接用 `rs_outbed_duration`/`rs_inbed_duration` |
| **大量场景缺模板** | 15 型仅 5 个模板（缺坐地、心率/呼吸、久坐、滞留、紧急求助）；13 型缺马桶久坐/淋浴过久/呼吸暂停/生命体征弱；**全型号无"房间滞留"、"区域滞留"、"异常时段出没"、"人员聚集"、"无人告警"模板** | 客户端内置 22+ 跨型号无模板配方 + 完整可视化自定义规则编排器，所有型号开箱即用 |

---

## 4. 平台 67 种告警事件类型（常用核心 UUID）

完整 67 种告警类型分布在 5 个分组：`事件告警`、`场景告警`、`离线告警`、`紧急救助`、`安装姿态`，分三级（一级/二级/三级）。以下为场景合成最常用的核心 ID（其中标注 ★ 为 `goodlife` 核心类型）：

| 告警名称 | `alertTypeId` | 级别 | 分组 |
|---|---|---|---|
| 跌倒告警 ★ | `e141180a7d00450eace42c1edaa8dae4` | 1 | 场景告警 |
| 疑似跌倒 ★ | `d4b95322e0b842ada58c25d123528402` | 1 | 场景告警 |
| 离床告警 ★ | `bcd0b61d0c144ce18929ef7ce701327a` | 2 | 场景告警 |
| 离床过久 | `7cedc5587f2a4dc49b0e7f5245122662` | 2 | 场景告警 |
| 床上坐起 ★ | `011bd59332f84250976a72e423bf5e40` | 1 | 场景告警 |
| 疑似床上坐起 ★ | `03fdad1617d04f7f913ea6de252ec128` | 1 | 场景告警 |
| 坠床告警 | `e3c1a3edc1784ba8bd763d9dc4df0a94` | 1 | 场景告警 |
| 坐地确认 ★ | `a3f7304ed58244baa8d3d9ae921e15b9` | 1 | 场景告警 |
| 坐地告警 ★ | `058b700a3f234cfd957343165a174349` | 1 | 场景告警 |
| 疑似坐地 ★ | `474c17eb8a184d9ab0500755269cf46a` | 1 | 场景告警 |
| 久坐告警 | `8e661285dd084a9d99214a10c5544fef` | 1 | 场景告警 |
| 马桶久坐 | `467e000c93b94b6eb1c60e884ca1d68f` | 3 | 场景告警 |
| 淋浴过久 | `a19bea60e335460196206de90a523271` | 3 | 场景告警 |
| Overstay Alert（滞留告警） | `ff7f4df294ad45a19ab40dd5e25d7852` | 1 | 场景告警 |
| 心率过高 ★ | `035cfeeef0a245cbac9f681e1d0e3fd1` | 1 | 场景告警 |
| 心率过低 ★ | `32a4111e83b2420b87c01e30dd361322` | 1 | 场景告警 |
| 呼吸过高 ★ | `781f3a27de7f4e7fabb564b633c410e0` | 1 | 场景告警 |
| 呼吸过低 ★ | `8603a8682f3640aaa2304f17c8df9056` | 1 | 场景告警 |
| 呼吸暂停 ★ | `8b68d9ea68a74cb49eb6a5fe45041e2e` | 1 | 场景告警 |
| 呼吸心率异常 ★ | `bf5c0cbe82bf42dcb148c48373e0ad9b` | 2 | 场景告警 |
| 生命体征弱告警 ★ | `1f757dde8a524171a7fa686b17914107` | 1 | 场景告警 |
| 过度睡眠 | `e1304dad0cba449f8671a92dc6d5bbd0` | 1 | 场景告警 |
| 入床提醒 | `321fdff0cfc54a60a0dbff1618396311` | 3 | 场景告警 |
| 进入房间 | `c5d866edb87c402192c5ac9b10b50007` | 3 | 场景告警 |
| 离开房间 | `7d38d400dd1042ad934c316c6c4d9f71` | 3 | 场景告警 |
| 离开区域告警 | `cea3de86454b475c9bc7b4aab10abfcd` | 2 | 场景告警 |
| 无人告警 | `17f70640099c429982ea55b5b03d2753` | 1 | 场景告警 |
| 人员聚集 | `a5fb482df8a7415682f5c042e24ccb1a` | 2 | 场景告警 |
| 异常时段人员出没 | `4c6bf47e5ba645a793e94e922762a216` | 1 | 场景告警 |
| 夜间离床异常 | `a3f6007c12fd4788bb10fee16ecdb3b9` | 1 | 场景告警 |
| 紧急求助 ★ | `2d8a24b474a84006b2f76a8eed742996` | 1 | 紧急救助 |
| 语音求助 ★ | `8bdb867f3f574186a06357bbc8fb2abe` | 1 | 紧急救助 |
| 卫生间紧急求助 | `98fcc20973994b78869fa629c34788c1` | 1 | 紧急救助 |
| 设备异常（声音过大） | `a4977e19941a43c2acaa0122197461e4` | 2 | 场景告警 |
| 门磁告警 | `9f639d3342ef490599db320bb48f528c` | 2 | 事件告警 |
| 火灾告警 / 烟雾告警 | `ce080cfe2f604ebe99c51172cccde7e6` / `7ee2e51f457a4be5b6d8f903946346c2` | 1 | 事件告警 |
| 燃气异常告警 | `a90049b3e77f49b2bdf5c4356c06f6ff` | 1 | 事件告警 |
| 水浸告警 | `d42da082f7bc43209088d732c3621ff7` | 1 | 事件告警 |

---

## 5. 无模板自定义告警架构（客户端实现）

客户端共享包 `@radar/setup` 中已落地两层无模板合成架构：

1. **知识与能力层**（`packages/radar-setup/src/scenes/catalog.ts`）：
   - 完整内置 6 / 13 / 15 / 12 / 2 / 1 / 5 型设备的能力画像、全部条件属性元数据（值枚举、范围、单位、2D 标识）、聚合方式、操作符、表达式函数库及告警类型常量。
2. **合成与校验层**（`packages/radar-setup/src/scenes/synthesizer.ts`）：
   - **20+ 内置无模板告警配方（`ALARM_RECIPES`）**：涵盖跌倒、坐地、离床（支持立即/延迟/夜间时段）、床上坐起、入床、过度睡眠、房间滞留、区域滞留、久坐、马桶久坐、淋浴过久、异常时段出没、进出房间、人员聚集、无人告警、心率/呼吸异常、呼吸暂停、生命体征弱、离线语音求助、蓝牙/按键求助、声音过大等，按设备型号自动合成最优、无 Bug 的 `Scene` JSON。
   - **自由自定义规则编排**：支持任意可视化多条件组合（`&`/`|`）、生效时间段（跨天）、条件表达式、延迟超时表达式、任意动作组合，带实时自然语言解读（`describeScene`）和固件级合法性校验（`validateScene`）。
   - **本机自定义方案库**：支持将自己调配的告警规则保存至本机（`ops:custom-alarm-presets`），单设备和批量下发均可随时复用。
