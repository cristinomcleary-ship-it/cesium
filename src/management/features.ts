export const MANAGEMENT_FEATURES = [
  {
    "id": "F01",
    "moduleId": "overview",
    "name": "项目关键指标",
    "userOperationAndResult": "选择项目和统计日期，查看经确认的完成情况、近期任务、待处理问题及资源缺口；点击数字进入对应业务清单",
    "suggestedTab": "project",
    "suggestedActions": [
      "metrics.query",
      "metric.drilldown"
    ]
  },
  {
    "id": "F02",
    "moduleId": "overview",
    "name": "我的工作与项目待办",
    "userOperationAndResult": "在“我的工作”处理个人任务，在有权限时切到项目全部待办；按逾期、今日和近期到期查看，点击事项直接执行当前动作",
    "suggestedTab": "mine",
    "suggestedActions": [
      "todos.query",
      "source.open"
    ]
  },
  {
    "id": "F03",
    "moduleId": "overview",
    "name": "近期作业与里程碑",
    "userOperationAndResult": "查看本周、下周作业和关键节点；选择任务查看负责人、前置条件和关联区域",
    "suggestedTab": "project",
    "suggestedActions": [
      "tasks.query",
      "task.open"
    ]
  },
  {
    "id": "F04",
    "moduleId": "overview",
    "name": "施工准备状态",
    "userOperationAndResult": "选择近期任务，查看人员、设备、材料、试验和资料准备情况；点击未满足项进入相应记录，明确协调人及完成期限",
    "suggestedTab": "project",
    "suggestedActions": [
      "readiness.query",
      "need.update"
    ]
  },
  {
    "id": "F05",
    "moduleId": "overview",
    "name": "统一搜索与对象详情",
    "userOperationAndResult": "输入任务名、区段名、问题编号、构件编号或资料标题；选中结果后打开同一详情，点击定位查看关联位置",
    "suggestedTab": "project",
    "suggestedActions": [
      "search.query",
      "selection.select",
      "camera.locate"
    ]
  },
  {
    "id": "F06",
    "moduleId": "overview",
    "name": "三维专题展示",
    "userOperationAndResult": "选择进度、质量、安全或资源主题，模型叠加用户定义对象的业务状态；点击对象查看依据，选择归位恢复总览",
    "suggestedTab": "project",
    "suggestedActions": [
      "scene.theme",
      "selection.select",
      "camera.home"
    ]
  },
  {
    "id": "F07",
    "moduleId": "overview",
    "name": "重点事项与趋势",
    "userOperationAndResult": "关注影响近期作业的事项，查看滞后原因、重复问题和临期审批；负责人可添加协调说明及后续动作",
    "suggestedTab": "project",
    "suggestedActions": [
      "trends.query",
      "action.create"
    ]
  },
  {
    "id": "F08",
    "moduleId": "overview",
    "name": "展示与汇报视图",
    "userOperationAndResult": "切换个人工作视图、项目统筹视图或全屏展示；保存常用筛选和视角，预览需要汇报的时间范围",
    "suggestedTab": "project",
    "suggestedActions": [
      "view.switch",
      "bookmark.create",
      "report.preview"
    ]
  },
  {
    "id": "F17",
    "moduleId": "field",
    "name": "施工前核验",
    "userOperationAndResult": "打开当日任务，按项目配置核对交底、人员、设备、材料、资料及外部许可记录；填写依据后由指定人员确认",
    "suggestedTab": "checks",
    "suggestedActions": [
      "check.create",
      "check.record",
      "check.confirm"
    ]
  },
  {
    "id": "F19",
    "moduleId": "field",
    "name": "质量检查与验收记录",
    "userOperationAndResult": "选择适用检查表，逐项填写通过、不通过或不适用，上传照片和结果；完成后形成检查记录",
    "suggestedTab": "checks",
    "suggestedActions": [
      "check.create",
      "check.record",
      "check.confirm"
    ]
  },
  {
    "id": "F20",
    "moduleId": "field",
    "name": "质量问题与整改",
    "userOperationAndResult": "对不合格条目创建质量问题，补充负责人及期限；整改提交后复核，通过关闭，未通过退回",
    "suggestedTab": "issues",
    "suggestedActions": [
      "issue.create",
      "issue.assign",
      "issue.submit",
      "issue.review"
    ]
  },
  {
    "id": "F21",
    "moduleId": "field",
    "name": "安全检查与风险事件",
    "userOperationAndResult": "从检查、现场发现或巡检证据登记事件，核查后指派整改；误报与重复单独记录处置结论",
    "suggestedTab": "issues",
    "suggestedActions": [
      "issue.create",
      "issue.assign",
      "issue.dismiss"
    ]
  },
  {
    "id": "F22",
    "moduleId": "field",
    "name": "手工空间对象管理",
    "userOperationAndResult": "用户在实际倾斜摄影中绘制施工区域、铁路范围闭合多边形，或点击建立风险点；命名保存，编辑可取消恢复",
    "suggestedTab": "spatial",
    "suggestedActions": [
      "geometry.new",
      "geometry.edit",
      "geometry.undo",
      "geometry.redo",
      "geometry.save"
    ]
  },
  {
    "id": "F23",
    "moduleId": "field",
    "name": "整改复核与过程追溯",
    "userOperationAndResult": "处理人提交措施和证据，复核人选择通过或退回并填写意见；查看每轮状态、操作人及历史位置",
    "suggestedTab": "issues",
    "suggestedActions": [
      "issue.start",
      "issue.submit",
      "issue.review",
      "issue.history"
    ]
  }
] as const;
