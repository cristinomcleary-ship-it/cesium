import { TemporaryWorksPanel } from "./temporaryWorksPanel";
import { previewNativeGlb } from "./nativeGlbPreview";
import { temporaryWorksStore } from "./temporaryWorksStore";
import { getTemporaryWorksClippingManager } from "./temporaryWorksGlbScene";
import { SceneLibrary } from "./sceneLibrary";
import { CadLoadRegistry } from "./cadLoadRegistry";
import { installRenderErrorRecovery, renderErrorSummaryHtml } from "./renderErrorRecovery";
import { detectsSoftwareRenderer, installCameraNavigationPerformance } from "./cameraNavigationPerformance";
import { CursorCoordinates } from "./cursorCoordinates";
import { pickMachinerySurface } from "./machinerySurfacePicker";
import { SceneDisplayPanel } from "./sceneDisplayPanel";
import { installWorkbenchCategories } from "./panelCategories";
import "./panelCategories.css";
import { ModelQualityTracker, type ModelQualityState } from "./modelQualityState";
import type { SafetyWorkspace } from "./safetyWorkspace";
import type { ManagementWorkspace } from "./managementWorkspace";
import "cesium/Build/Cesium/Widgets/widgets.css";
import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  Cesium3DTileset,
  Color,
  CzmlDataSource,
  GeoJsonDataSource,
  HeadingPitchRoll,
  HeadingPitchRange,
  Ion,
  CartographicGeocoderService,
  IonResource,
  type ImageryLayer,
  type ImageryProvider,
  KmlDataSource,
  Math as CesiumMath,
  Matrix4,
  Model,
  type PrimitiveCollection,
  RequestScheduler,
  SceneMode,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Transforms,
  UrlTemplateImageryProvider,
  Viewer,
} from "cesium";
import { cadImportFileName, type CadImportPackage } from "./cadImport";
import { createCadImportFromDwgInWorker, readCadImportInWorker } from "./cadImportWorkerClient";
import { clampCadToScene, getCadBoundingSphere, getCadModelSamplingExclusions, loadCadImport, useSampledCadHeights } from "./dxfLoader";
import { loadCadPrimitiveCollection } from "./cadPrimitiveLoader";
import { loadLocalImagery, type LocalImageryResult } from "./localImagery";
import { UnavailableMapTileDiscardPolicy } from "./imageryOverzoom";
import { ModelEditor, type EditMode, type EditableModel } from "./modelEditor";
import { applyModelAppearance, getModelAppearance } from "./modelAppearance";
import { ModelAppearancePanel } from "./modelAppearancePanel";
import { PhotogrammetryEditor } from "./photogrammetryEditor";
import { beginPickPlacement, getPlacementPreviewPosition, createAnchoredModelMatrix, fetchGlbPlacementBounds, type ModelPlacementBounds } from "./modelPlacement";
import { gaussKrugerToWgs84, inferredZoneNumber, parseLongitude, type GaussAxisOrder, type GaussEllipsoid } from "./coordinateUtils";
import { recoverSceneClipping } from "./destroyedClippingRecovery";
import { SurfaceEditController } from "./surfaceEditController";
import { SceneEffectsCoordinator } from "./sceneEffectsCoordinator";
import { EngineeringComponentsController } from "./engineeringComponents/controller";
import { ModelContactOcclusionController } from './modelContactOcclusion/controller';
import { ThreeDReport, threeDReportPanelHtml, threeDReportStageHtml } from "./threeDReport";
import { MarkupTools, markupPanelHtml } from "./markupTools";
import {
  ElectronicSandTable,
  electronicSandTablePanelHtml,
  type SandTableFocusMode,
} from "./electronicSandTable";
import {
  ElectronicSandTablePresentation,
  electronicSandTableStageHtml,
} from "./electronicSandTablePresentation";
import { SandTableFacilities } from "./sandTableFacilities";
import { SandTableProjectControl } from "./sandTableProjectControl";
import {
  DigitalTwinDataCenter,
  dataResourceFromImport,
  type BusinessRecordInput,
  type DataResourceInput,
  type DigitalTwinBusinessRecord,
  type DigitalTwinDataResource,
  type DigitalTwinProject,
  type ProjectStatus,
  type ProjectType,
} from "./digitalTwinDataCenter";
import {
  DigitalTwinOverview,
  type DigitalTwinOverviewSnapshot,
  type DigitalTwinResourceRecord,
} from "./digitalTwinOverview";
import { VideoArFusion, videoArFusionPanelHtml, type SavedReplaySettings } from "./videoArFusion";
import { VideoModelOverlay, videoModelOverlayPanelHtml, type SavedVideoOverlaySettings } from "./videoModelOverlay";
import type { LibraryRecord } from "./projectLibrary";
import type { CadCoordinateOptions, CadDisplayMode, ImportRecord, TilesetOptions } from "./types";
import "./style.css";
import { installFunctionCenters, type FunctionCenterAction, type FunctionCentersController } from './functionCenters';
import './functionCenters.css';
import './workbenchTheme.css';
import { workbenchIcon } from './workbenchIcons';
import { ScenePresentation, type ScenePresentationAction, type ScenePresentationItem } from './scenePresentation';
import { bindRecordingArNavigation } from './recordingArNavigation';
import { combinedSceneBounds, presentationOverrides, viewLayerVisible, type PresentationView } from './scenePresentationViews';
import { prepareWorkbenchLeave } from './workbenchNavigation';
import { UndergroundPipelinesController } from './undergroundPipelines/controller';
import { GaussianSplatsController } from './gaussianSplats/controller';
import { LiveCameraDisplay } from './liveCameraDisplay';
import { LiveCameraNavigation } from './liveCameraNavigation';
import { captureLiveCameraPose } from './liveCameraProjection';
import { LiveCameraSetup } from './liveCameraSetup';

let temporaryWorks: TemporaryWorksPanel | undefined;
let undergroundPipelines: UndergroundPipelinesController | undefined;
let gaussianSplats: GaussianSplatsController | undefined;
let surfaceEdits: SurfaceEditController | undefined;
let engineeringComponents: EngineeringComponentsController | undefined;
let modelContactOcclusion: ModelContactOcclusionController | undefined;
let sceneDisplayPanel: SceneDisplayPanel | undefined;
let functionCenters: FunctionCentersController | undefined;
let scenePresentation: ScenePresentation | undefined;
let liveCameraDisplay: LiveCameraDisplay | undefined;
let liveCameraSetup: LiveCameraSetup | undefined;
let requestedCameraSetupId: string | undefined;
let scenePresentationItems: readonly ScenePresentationItem[] = [];
let scenePresentationReady = false;
let scenePresentationError: string | undefined;
let presentationView: PresentationView | undefined;
let pendingPresentationView: PresentationView | undefined;
let presentationContext: string | undefined;
let sceneModelsReady = false;
let sceneDisplayReady = false, sceneDisplayFrame = 0;
let sceneDisplayOverrides: Record<string, boolean> = Object.create(null);

const token = import.meta.env.VITE_CESIUM_ION_TOKEN?.trim();
if (token) Ion.defaultAccessToken = token;

document.querySelector<HTMLDivElement>("#app")!.innerHTML = `
  <div class="shell workbench-right-dock">
    <header class="app-header">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">${workbenchIcon('cube')}</span>
        <div><strong>工程数据浏览器</strong><small>CESIUM · CAD · 3D TILES</small></div>
      </div>
      <nav class="tabs" aria-label="功能菜单">
        <button class="tab" data-tab="overview" data-label="平台总览">${workbenchIcon('overview')}平台总览</button>
        <button class="tab" data-tab="sandtable" data-label="电子沙盘">${workbenchIcon('sandtable')}电子沙盘</button>
        <button class="tab active" data-tab="cad" data-label="CAD 图纸" aria-current="page">${workbenchIcon('cad')}CAD 图纸</button>
        <button class="tab" data-tab="models" data-label="工程模型">${workbenchIcon('cube')}工程模型</button>
        <button class="tab" data-tab="temporary-works" data-label="临建规划">${workbenchIcon('construction')}临建规划</button>
        <button class="tab" data-tab="underground-pipelines" data-label="地下管线">${workbenchIcon('pipeline')}地下管线</button>
        <button class="tab" data-tab="machinery" data-label="施工机械">${workbenchIcon('machinery')}施工机械</button>
        <button class="tab" data-tab="rail-safety" data-label="邻近营业线管控">${workbenchIcon('safety')}邻近营业线管控</button>
        <button class="tab" data-tab="tiles" data-label="倾斜摄影">${workbenchIcon('tiles')}倾斜摄影</button>
        <button class="tab" data-tab="gaussian-splats" data-label="高斯泼溅">${workbenchIcon('splats')}高斯泼溅</button>
        <button class="tab" data-tab="gis" data-label="GIS 数据">${workbenchIcon('gis')}GIS 数据</button>
        <button class="tab" data-tab="videoar" data-label="视频 AR">${workbenchIcon('video')}视频 AR</button>
        <button class="tab" data-tab="live-cameras" data-label="监控机位">${workbenchIcon('video')}监控机位</button>
        <button class="tab" data-tab="markup" data-label="标绘">${workbenchIcon('markup')}标绘</button>
        <button class="tab" data-tab="report" data-label="3维汇报">${workbenchIcon('report')}3维汇报</button>
      </nav>
      <button id="returnScenePresentation" class="text-button presentation-return-button" type="button">${workbenchIcon('display')}返回展示页</button>
      <a href="/ar-v2.html" class="text-button" title="独立视觉定位与融合">AR V2</a>
      <div class="workspace-mode"><span class="workspace-pulse"></span><span>数字孪生工作台</span></div>
    </header>
    <aside class="sidebar">
      <nav class="workbench-dock-tabs" aria-label="右侧工作区"><button type="button" data-dock="display" aria-pressed="true">${workbenchIcon('display')}场景显示</button><button type="button" data-dock="editor" aria-pressed="false">${workbenchIcon('settings')}参数编辑</button></nav>
      <div id="workbenchDisplayHost"></div>
      <div id="workbenchEditorHost" hidden>
      <div class="workbench-parameters">
      <section class="layers-section scene-explorer" aria-labelledby="sceneExplorerTitle">
        <div class="section-title">
          <div class="scene-explorer-title"><small>SCENE CONTENT</small><span id="sceneExplorerTitle">图层与标绘</span></div>
          <button id="clearAll" class="text-button" title="删除全部保存资料，退出软件不需要清空">删除全部资料</button>
        </div>
        <div id="layers" class="layers-empty">尚未加载工程数据</div>
        <section class="workbench-machinery-objects" aria-label="施工机械对象"><div class="section-title"><strong>施工机械</strong><button type="button" id="openWorkbenchMachinery" class="text-button">添加 / 编辑</button></div><div id="workbenchMachineryObjects" aria-live="polite">正在读取施工机械…</div><button type="button" id="machineryAccountEntry" class="text-button" hidden>统一账号与项目权限</button></section>
        <details class="saved-library">
          <summary>本机资料库 <span id="libraryStatus">正在读取资料…</span></summary>
          <div id="savedLibrary"></div>
        </details>
        <button id="openMarkupWorkspace" class="scene-markup-overview" type="button">
          <span><small>MARKUPS</small><strong>标绘对象</strong></span>
          <span><b id="sceneMarkupCount">0</b><small id="sceneMarkupOverview">尚未创建</small></span>
        </button>
        <p class="scene-explorer-hint">工程图层与标绘分别管理，互不影响</p>
      </section>
      <div class="active-tool-heading">
        <div><small>当前功能</small><strong id="activeToolTitle">CAD 图纸</strong></div>
        <span>参数与对象信息</span>
      </div>
      <main class="panel-scroll">
        ${electronicSandTablePanelHtml}
        <section class="panel digital-twin-sidebar" data-panel="overview">
          <div class="digital-twin-sidebar__heading">
            <small>DIGITAL TWIN DATA CENTER</small>
            <strong>项目总览与统一数据中心</strong>
            <p>汇总工程图层、标绘和3维汇报；原业务数据仍由各自模块安全管理。</p>
          </div>
          <details open>
            <summary>项目资料</summary>
            <label>项目名称<input id="digitalTwinProjectName" maxlength="160" value="当前工程数字孪生项目" /></label>
            <div class="field-grid details-grid">
              <label>项目类型<select id="digitalTwinProjectType"><option value="infrastructure">基础设施</option><option value="municipal">市政工程</option><option value="building">房建工程</option><option value="survey">测绘项目</option><option value="other">其他</option></select></label>
              <label>项目状态<select id="digitalTwinProjectStatus"><option value="active">建设中</option><option value="planned">筹备中</option><option value="paused">暂停</option><option value="completed">已完成</option><option value="archived">已归档</option></select></label>
              <label>项目负责人<input id="digitalTwinProjectOwner" maxlength="160" placeholder="可选" /></label>
              <label>项目位置<input id="digitalTwinProjectLocation" maxlength="160" placeholder="城市、标段或工点" /></label>
            </div>
            <label>项目说明<textarea id="digitalTwinProjectDescription" rows="3" maxlength="2000" placeholder="项目范围、建设阶段或数据说明"></textarea></label>
            <button class="primary" id="saveDigitalTwinProject">保存项目资料</button>
          </details>
          <div class="digital-twin-sidebar__stats" aria-label="统一数据统计">
            <article><strong id="digitalTwinLayerCount">0</strong><span>工程图层</span></article>
            <article><strong id="digitalTwinVisibleCount">0</strong><span>当前显示</span></article>
            <article><strong id="digitalTwinMarkupCount">0</strong><span>标绘对象</span></article>
            <article class="warning"><strong id="digitalTwinAlertCount">0</strong><span>活动预警</span></article>
          </div>
          <button class="primary digital-twin-open-overview" id="openDigitalTwinOverview">打开全屏项目总览</button>
          <button class="secondary" id="exportDigitalTwinCatalog">导出数据目录</button>
          <p class="hint" id="digitalTwinStorageStatus">数据目录元数据保存在本机浏览器；模型、视频和照片不会重复写入目录。</p>
        </section>
        <section class="panel" data-panel="temporary-works" aria-label="临建规划"></section>
        <section class="panel" data-panel="underground-pipelines" aria-label="地下管线"></section>
        <section class="panel" data-panel="gaussian-splats" aria-label="高斯泼溅"></section>
        <section class="panel" data-panel="live-cameras" aria-label="监控机位"></section>
        <section class="panel" data-panel="machinery"><h2>施工机械</h2><p>在当前 Cesium 场景放置吊机、桩机与挖机。右侧面板编辑尺寸与位置，保存到同一工程资源台账。</p><p>关闭编辑面板或切换功能后，已保存的机械仍显示在场景中。可在右侧“场景显示 → 施工机械”中定位和管理全部机械。</p></section>
        <section class="panel" data-panel="rail-safety"><h2>邻近营业线管控</h2><p>定义防护人员站位与责任区、铁路设备及线路安全限界，配置机械施工分类、工作范围、倾覆范围、活动范围与分类区域，实时提示越级和越界报警。</p><p>尺寸单位 m。范围与人员位置由用户定义；相交结果为当前参数下的平面几何筛查。</p><button type="button" id="reopenRailSafety" class="text-button">打开管控面板</button></section>
        <section class="panel active" data-panel="cad">
          <div class="dropzone" id="cadDropzone">
            <input id="cadFile" type="file" accept=".dwg,.cadimport" hidden />
            <span class="drop-icon">⌁</span><strong>选择 DWG 或 CAD 导入文件</strong>
            <small>DWG 在浏览器本地生成 .cadimport，不调用 AutoCAD</small>
          </div>
          <label>坐标定位方式<select id="cadMode"><option value="local">本地工程坐标（指定锚点）</option><option value="gaussKruger">高斯-克吕格（中央子午线/分带）</option><option value="crs">已有 EPSG / Proj4 坐标</option></select></label>
          <label>显示模式<select id="cadDisplayMode"><option value="absolute">保持图纸高程</option><option value="terrain">紧贴地表</option><option value="model">依附倾斜摄影/三维模型</option></select></label>
          <p class="hint" id="cadDisplayHint">保持 CAD 原始 Z 坐标和设置的高程。</p>
          <div id="localFields" class="field-grid">
            <label>锚点经度<input id="anchorLon" type="number" step="any" value="116.3913" /></label>
            <label>锚点纬度<input id="anchorLat" type="number" step="any" value="39.9075" /></label>
            <label>锚点高程（米）<input id="anchorAlt" type="number" step="any" value="0" /></label>
            <label>CAD 基准 X<input id="referenceX" type="number" step="any" value="0" /></label>
            <label>CAD 基准 Y<input id="referenceY" type="number" step="any" value="0" /></label>
            <label>坐标旋转角（°，逆时针为正）<input id="cadRotation" type="number" step="any" value="0" /></label>
            <label>缩放比例<input id="cadScale" type="number" step="any" value="1" /></label>
          </div>
          <div id="crsFields" class="hidden">
            <label>源坐标系<input id="sourceCrs" value="EPSG:4326" placeholder="EPSG:3857 或完整 Proj4 定义" /></label>
            <label>高程偏移（米）<input id="cadHeight" type="number" step="any" value="0" /></label>
            <p class="hint">常用 EPSG:4326、EPSG:3857；其他坐标系可粘贴完整 Proj4 定义。</p>
          </div>
          <div id="gaussFields" class="hidden">
            <div class="field-grid">
              <label>中央子午线（任意经度）<input id="centralMeridian" type="text" value="117" placeholder="120.783333 或 120°47′" /></label>
              <label>带号推算方法<select id="zoneWidth"><option value="3">3° 分带（仅推算带号）</option><option value="6">6° 分带（仅推算带号）</option></select></label>
              <label>参考椭球<select id="gaussEllipsoid"><option value="GRS80">CGCS2000（GRS80）</option><option value="WGS84">WGS84</option><option value="IAU76">西安80（IAG75近似）</option><option value="krass">北京54（Krassovsky）</option></select></label>
              <label>CAD 坐标顺序<select id="gaussAxis"><option value="northEast">X=北坐标，Y=东坐标</option><option value="eastNorth">X=东坐标，Y=北坐标</option></select></label>
              <label class="check-label"><input id="zonePrefix" type="checkbox" /> 东坐标含带号前缀</label>
              <label>带号（可修改）<input id="zoneNumber" type="number" value="39" /></label>
              <label>高程偏移（米）<input id="gaussHeight" type="number" step="any" value="0" /></label>
            </div>
            <p class="hint">中央子午线可输入任意值，如 120.783333 或 120°47′；不会按3°/6°取整。分带方法仅用于推算东坐标中的带号前缀。</p>
          </div>
          <button class="primary" id="loadCad">生成导入文件并加载</button>
          <button class="secondary hidden" id="downloadCadImport">下载生成的 .cadimport</button>
          <div id="dwgStatus" class="converter-status"><span class="available">独立 DWG 解析</span><span>浏览器本地处理</span><span>无需 AutoCAD 初始化</span></div>
          <div class="notice"><strong>处理方式</strong><p>首次选择 DWG 时，页面会在本机内存中展开图层和块参照，并生成专用 .cadimport。可下载保存；以后直接选择该文件即可快速加载，坐标参数仍可随时修改。</p></div>
        </section>
        <section class="panel" data-panel="models">
          <div class="dropzone" id="modelDropzone">
            <input id="modelFile" type="file" accept=".dwg,.rvt,.skp,.glb" hidden />
            <span class="drop-icon">⬡</span><strong>选择或拖入三维模型</strong>
            <small>DWG · RVT · SKP · GLB</small>
          </div>
          <div id="converterStatus" class="converter-status">正在检测本机转换能力…</div>
          <label>初始放置方式<select id="modelPlacement"><option value="mapPick" selected>在场景中点选位置（推荐）</option><option value="customGeo">自定义经纬度放置</option><option value="customGauss">自定义高斯-克吕格坐标</option><option value="coordinates">使用模型坐标</option></select></label>
          <p id="modelPickHint" class="hint">上传转换完成后，在场景中点击放置位置；之后可平移、升降和旋转调整。</p>
          <div id="modelCustomFields" class="field-grid hidden">
            <label>经度<input id="modelLon" type="number" step="any" value="116.3913" /></label>
            <label>纬度<input id="modelLat" type="number" step="any" value="39.9075" /></label>
            <label>高程（米）<input id="modelHeight" type="number" step="any" value="0" /></label>
            <label>初始旋转（度）<input id="modelHeading" type="number" step="any" value="0" /></label>
            <label>模型比例<input id="modelScale" type="number" step="any" min="0.000001" value="1" /></label>
          </div>
          <div id="modelGaussFields" class="hidden">
            <div class="field-grid">
              <label>模型北坐标 X<input id="modelNorthing" type="number" step="any" placeholder="例如 3378123.45" /></label>
              <label>模型东坐标 Y<input id="modelEasting" type="number" step="any" placeholder="例如 512345.67" /></label>
              <label>中央子午线（任意经度）<input id="modelCentralMeridian" type="text" value="117" placeholder="120.783333 或 120°47′" /></label>
              <label>带号推算方法<select id="modelZoneWidth"><option value="3">3° 分带（仅推算带号）</option><option value="6">6° 分带（仅推算带号）</option></select></label>
              <label>参考椭球<select id="modelGaussEllipsoid"><option value="GRS80">CGCS2000（GRS80）</option><option value="WGS84">WGS84</option><option value="IAU76">西安80</option><option value="krass">北京54</option></select></label>
              <label class="check-label"><input id="modelZonePrefix" type="checkbox" /> 东坐标含带号前缀</label>
              <label>带号<input id="modelZoneNumber" type="number" value="39" /></label>
              <label>高程（米）<input id="modelGaussHeight" type="number" step="any" value="0" /></label>
              <label>初始旋转（度）<input id="modelGaussHeading" type="number" step="any" value="0" /></label>
              <label>模型比例<input id="modelGaussScale" type="number" step="any" min="0.000001" value="1" /></label>
            </div>
            <p class="hint">模型的落点按北坐标、东坐标换算；中央子午线支持任意十进制度或度分秒。</p>
          </div>
          <div id="modelCoordinateHint" class="notice hidden"><strong>模型坐标要求</strong><p>仅适用于转换结果已经使用 WGS84 地心地固（ECEF）世界坐标的模型。普通建筑局部坐标请选择在场景中点选位置。</p></div>
          <div class="model-load-actions">
            <button class="primary" id="loadModel">转换并加载模型</button>
            <button class="secondary hidden" id="cancelModelLoad" type="button">取消当前任务</button>
          </div>
          <p id="modelLoadStatus" class="hint" aria-live="polite">选择文件后会先检查本机转换能力，不可用时不会上传文件。</p>
          <div class="notice"><strong>源格式说明</strong><p>GLB 可直接加载。SKP 使用后台转换组件生成 GLB，不启动 SketchUp 窗口；DWG、RVT 使用配置的转换器。状态不可用时请按安装说明补齐组件。</p></div>
        </section>
        <section class="panel" data-panel="tiles">
          <div class="dropzone compact" id="ccFolderZone">
            <span class="drop-icon">▱</span><strong>加载本机 CC 生产目录</strong>
            <small>粘贴 Data 文件夹或其上级生产目录的完整路径</small>
          </div>
          <label>CC 目录路径<input id="ccFolderPath" type="text" placeholder="例如 D:\\CC项目\\Production_1\\Data" /></label>
          <button class="secondary" id="loadCcFolder">检测目录并加载</button>
          <div id="ccScanStatus" class="converter-status hidden"></div>
          <div class="or"><span>或加载网络服务</span></div>
          <label>tileset.json 地址<input id="tilesUrl" type="url" placeholder="https://server/model/tileset.json" /></label>
          <div class="or"><span>或者</span></div>
          <label>Cesium ion Asset ID<input id="ionAssetId" type="number" min="1" placeholder="需要在 .env.local 配置 Token" /></label>
          <label>显示清晰度<select id="tilesQuality"><option value="high" selected>高清（推荐）</option><option value="ultra">超清（显存占用较高）</option><option value="balanced">流畅</option><option value="custom">自定义</option></select></label>
          <p class="hint">高清会请求更精细的瓦片并按屏幕实际像素渲染；超清适合近距离检查，数据量和显存占用会明显增加。</p>
          <div id="tilesQualityStatus" class="notice" aria-live="polite">尚未加载倾斜摄影。</div>
          <details>
            <summary>位置校正与显示质量</summary>
            <div class="field-grid details-grid">
              <label>经度偏移（度）<input id="tilesLon" type="number" step="any" value="0" /></label>
              <label>纬度偏移（度）<input id="tilesLat" type="number" step="any" value="0" /></label>
              <label>高程偏移（米）<input id="tilesHeight" type="number" step="any" value="0" /></label>
              <label>细节误差（越小越清晰）<input id="tilesSse" type="number" min="0.5" max="64" step="0.5" value="4" /></label>
            </div>
          </details>
          <button class="primary" id="loadTiles">加载倾斜摄影</button>
          <div class="notice"><strong>CC 格式判断</strong><p>目录中有 3D Tiles 入口 JSON 才能直接加载。只有 OSGB、3MX/3MXB 时，请在 CC 中新建 Production，输出格式选择 Cesium 3D Tiles 后再加载。</p></div>
        </section>
        <section class="panel" data-panel="gis">
          <div class="dropzone" id="gisDropzone">
            <input id="gisFile" type="file" accept=".geojson,.json,.czml,.kml,.kmz" hidden />
            <span class="drop-icon">◇</span><strong>选择或拖入 GIS 文件</strong>
            <small>GeoJSON · TopoJSON · CZML · KML · KMZ</small>
          </div>
          <button class="primary" id="loadGis">加载 GIS 数据</button>
          <button type="button" id="cancelGis" hidden>取消 GIS 加载</button>
        </section>
        ${videoModelOverlayPanelHtml}
        <div hidden style="display:none" aria-hidden="true">${videoArFusionPanelHtml.replace('data-panel="videoar"', 'data-panel="legacyvideoar"')}</div>
        ${markupPanelHtml}
        ${threeDReportPanelHtml}
      </main>
      </div>
      </div>
      <footer><span class="status-dot"></span><span id="status">Cesium 已就绪</span></footer>
    </aside>
    <section class="viewport">
      <div id="cesiumContainer"></div>
      <div id="digitalTwinOverviewHost"></div>
    <div id="safetyWorkspaceHost"></div>
      ${electronicSandTableStageHtml}
      <div class="topbar">
        <span id="coords">经度 -- · 纬度 -- · 高程 --</span>
        <div class="map-controls"><label>底图<select id="basemap"><option value="street">街道图</option><option value="satellite">Esri 卫星影像</option><option value="custom">自定义卫星底图</option><option value="local">本地影像文件</option><option value="none">无底图</option></select></label><button id="configureBasemap" title="设置底图" aria-label="设置底图">${workbenchIcon('settings')}</button><button id="homeView" title="返回初始视角" aria-label="返回初始视角">${workbenchIcon('home')}</button></div>
      </div>
      <div id="customBasemapPanel" class="basemap-panel hidden">
        <div class="basemap-panel-title"><strong>自定义卫星底图</strong><button id="closeBasemapPanel" title="关闭">×</button></div>
        <label>服务类型<select id="customBasemapType"><option value="xyz">XYZ 瓦片</option><option value="tms">TMS 瓦片</option><option value="arcgis">ArcGIS MapServer</option></select></label>
        <label>影像服务地址<input id="customBasemapUrl" type="url" placeholder="https://example.com/tiles/{z}/{x}/{y}.jpg" /></label>
        <div class="field-grid basemap-fields"><label>最大层级<input id="customBasemapMaxLevel" type="number" min="0" max="30" value="19" /></label><label>影像署名<input id="customBasemapCredit" type="text" placeholder="影像提供单位" /></label></div>
        <p class="hint" id="customBasemapHint">XYZ 地址需包含 {z}、{x}、{y}；ArcGIS 可直接填写以 MapServer 结尾的服务地址。</p>
        <button class="primary" id="applyCustomBasemap">保存并应用</button>
      </div>
      <div id="localBasemapPanel" class="basemap-panel hidden">
        <div class="basemap-panel-title"><strong>选择已下载的卫星影像</strong><button id="closeLocalBasemapPanel" title="关闭">×</button></div>
        <label class="local-file-button">选择影像文件<input id="localBasemapFile" type="file" accept=".png,.jpg,.jpeg,.webp,.tif,.tiff,.mbtiles,.lyr,.lyrx" hidden /></label>
        <div id="localBasemapSelection" class="local-file-name">支持 PNG/JPG/WEBP、GeoTIFF、MBTiles、LYR/LYRX</div>
        <label id="lyrHistoryField" class="hidden">历史影像版本<select id="lyrHistoryChoice"></select></label>
        <div id="localImageBounds">
          <p class="hint">普通图片没有地理坐标，请填写图片覆盖范围（WGS84 经纬度）。GeoTIFF 和 MBTiles 会自动读取。</p>
          <div class="field-grid basemap-bounds"><label>西边界<input id="localWest" type="number" step="any" value="73" /></label><label>南边界<input id="localSouth" type="number" step="any" value="18" /></label><label>东边界<input id="localEast" type="number" step="any" value="135" /></label><label>北边界<input id="localNorth" type="number" step="any" value="54" /></label></div>
        </div>
        <button class="primary" id="applyLocalBasemap">读取并应用</button>
        <p class="hint">文件只在当前页面本地读取，不上传。关闭或刷新页面后需重新选择。</p>
      </div>
      <div id="surfaceEditPanel" class="surface-edit-panel hidden"></div>
      <div id="modelPlacementPrompt" class="model-placement-prompt" hidden role="status"><span>请在场景中点击模型放置位置，可先移动或缩放视图。Esc 取消。</span><button id="cancelModelPlacement" type="button">取消放置</button></div>
      <div id="modelTools" class="model-tools hidden">
        <div class="tool-title"><span>模型位置调整</span><small id="editingModelName"></small><button id="finishModelEditing" type="button" title="结束调整并锁定位置（Esc）">完成调整</button></div>
        <div class="tool-buttons">
          <button data-edit-mode="horizontal" class="active">↔ 水平拖动</button>
          <button data-edit-mode="vertical">↕ 上下移动</button>
          <button data-edit-mode="rotate">↻ 旋转方向</button>
          <button id="resetModelTransform">重置</button>
        </div>
        <div class="model-transform-fields"><label>向东（m）<input id="modelEditEast" type="number" step="0.1" value="0"></label><label>向北（m）<input id="modelEditNorth" type="number" step="0.1" value="0"></label><label>升高（m）<input id="modelEditUp" type="number" step="0.1" value="0"></label><label>旋转（°）<input id="modelEditHeading" type="number" step="0.1" value="0"></label></div>
        <div id="modelRotationControls" class="model-rotation-controls" hidden><button type="button" data-model-rotate="-1">−1°</button><span>中心轴为旋转基准 · 按住 Shift 精调</span><button type="button" data-model-rotate="1">+1°</button></div>
        <div class="tool-buttons model-transform-actions"><button id="applyModelTransform" type="button">应用数值</button><button id="relocateModel" type="button">重新点选位置</button><button id="locateEditingModel" type="button">定位此模型</button></div>
        <div id="modelTransformReadout">东 0.00m · 北 0.00m · 高 0.00m · 旋转 0.00°</div>
        <div class="tool-hint">仅当前模型可拖动；修改自动保存。旋转时按住 Shift 缩小为 1/10 步长；完成调整或 Esc 锁定位置。</div>
      </div>
      ${threeDReportStageHtml}
      <div id="toast" role="status"></div>
    </section>
  </div>`;

const viewer = new Viewer("cesiumContainer", {
  baseLayer: false,
  baseLayerPicker: false,
  // Local projects need no Ion service. Coordinate search remains available without a token.
  geocoder: token ? true : [new CartographicGeocoderService()],
  homeButton: false,
  sceneModePicker: true,
  navigationHelpButton: false,
  animation: false,
  timeline: false,
  fullscreenButton: false,
  infoBox: true,
  selectionIndicator: true,
  terrainProvider: undefined,
  useBrowserRecommendedResolution: false,
  showRenderLoopErrors: false,
  // A preference lets the browser choose an available GPU without rejecting
  // integrated/software fallback on devices without a high-performance GPU.
  contextOptions: { webgl: { alpha: true, powerPreference: "high-performance", failIfMajorPerformanceCaveat: false } },
});
// Leave enough headroom for 3D Tiles/CAD interaction while online imagery is
// filling. Excessive tile fan-out was causing large release bursts on switches.
RequestScheduler.maximumRequests = 40;
RequestScheduler.maximumRequestsPerServer = 10;
viewer.resolutionScale = 1;
// Software GPUs can stall the page on synchronous navigation depth readback.
// Keep hardware navigation and every explicit model/survey pick unchanged.
const cameraNavigationPerformance = installCameraNavigationPerformance(viewer.scene, {
  enabled: detectsSoftwareRenderer(viewer.canvas),
  shouldUseLightweightNavigation: () => !viewer.trackedEntity && Matrix4.equals(viewer.camera.transform, Matrix4.IDENTITY),
});
function onPageDispose(dispose: () => void): void {
  // beforeunload may be cancelled while an upload is still pending. Keep the
  // live scene and drafts intact until navigation actually leaves this page.
  const listener = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    window.removeEventListener("pagehide", listener); dispose();
  };
  window.addEventListener("pagehide", listener);
}
onPageDispose(() => cameraNavigationPerformance.dispose());
type CustomBasemap = { type: "xyz" | "tms" | "arcgis"; url: string; maximumLevel: number; credit: string };
const CUSTOM_BASEMAP_KEY = "cesium-custom-basemap-v1";
let localImagery: LocalImageryResult | null = null;
let selectedLocalImageryFile: File | null = null;
let lyrTileChoices: Array<{ id: string; label: string; url: string }> = [];
const basemapLayers = new Map<string, ImageryLayer>();
let activeBasemapKey = "";
let presentationBasemapKey: string | undefined;
let customBasemapSignature = "";
let lastBasemapErrorNotice = 0;
let tileImageryReleasePatched = false;
let digitalTwinSyncReady = false;
let electronicSandTable: ElectronicSandTable | null = null;
let sandTableProjectControl: SandTableProjectControl | null = null;
let sandTablePresentation: ElectronicSandTablePresentation | null = null;
let sandTableFacilities: SandTableFacilities | null = null;
let electronicSandTableRefreshFrame = 0;

function scheduleElectronicSandTableRefresh() {
  if (!electronicSandTable || electronicSandTableRefreshFrame) return;
  electronicSandTableRefreshFrame = window.requestAnimationFrame(() => {
    electronicSandTableRefreshFrame = 0;
    electronicSandTable?.refreshLayers();
    sandTableProjectControl?.refreshLayers();
    sandTablePresentation?.refresh();
  });
}

type InternalImagery = { releaseReference: () => number; isDestroyed?: () => boolean };
type InternalTileImagery = { readyImagery?: InternalImagery; loadingImagery?: InternalImagery; freeResources: () => void };
type InternalGlobe = { _surface?: { _levelZeroTiles?: Array<{ data?: { imagery?: InternalTileImagery[] } }> } };

function applyBasemapVisibility() {
  const visibleKey = presentationBasemapKey ?? activeBasemapKey;
  for (const [key, layer] of basemapLayers) {
    if (layer.isDestroyed()) continue;
    const active = key === visibleKey;
    const targetAlpha = active ? 1 : 0;
    if (layer.alpha !== targetAlpha) layer.alpha = targetAlpha;
    // Until the idempotent release guard is installed, alpha switching keeps
    // startup safe. Afterwards show=false prevents invisible layers from
    // consuming the same request pool as 3D Tiles.
    if (tileImageryReleasePatched && layer.show !== active) layer.show = active;
  }
}

const removeTileImageryPatchListener = viewer.scene.postRender.addEventListener(() => {
  if (tileImageryReleasePatched) return;
  const levelZeroTiles = (viewer.scene.globe as unknown as InternalGlobe)._surface?._levelZeroTiles;
  const sample = levelZeroTiles?.flatMap((tile) => tile.data?.imagery ?? [])[0];
  if (!sample) return;
  const prototype = Object.getPrototypeOf(sample) as InternalTileImagery & { __idempotentReleaseInstalled?: boolean };
  if (!prototype.__idempotentReleaseInstalled) {
    prototype.freeResources = function safeFreeResources(this: InternalTileImagery) {
      const ready = this.readyImagery;
      const loading = this.loadingImagery;
      // Clear first so a repeated cleanup from the replacement queue is a no-op.
      this.readyImagery = undefined;
      this.loadingImagery = undefined;
      for (const imagery of ready === loading ? [ready] : [ready, loading]) {
        if (!imagery) continue;
        try {
          if (!imagery.isDestroyed?.()) imagery.releaseReference();
        } catch (error) {
          if (!/object was destroyed|destroy\(\) was called/i.test(String(error))) throw error;
        }
      }
    };
    prototype.__idempotentReleaseInstalled = true;
  }
  tileImageryReleasePatched = true;
  removeTileImageryPatchListener();
  applyBasemapVisibility();
});

function savedCustomBasemap(): CustomBasemap | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(CUSTOM_BASEMAP_KEY) || "null") as Partial<CustomBasemap> | null;
    if (!parsed || !["xyz", "tms", "arcgis"].includes(parsed.type || "") || typeof parsed.url !== "string") return null;
    return { type: parsed.type as CustomBasemap["type"], url: parsed.url, maximumLevel: Number(parsed.maximumLevel) || 19, credit: parsed.credit || "自定义影像" };
  } catch { return null; }
}

function customBasemapTemplate(config: CustomBasemap): string {
  let url = config.url.trim();
  if (!/^https?:\/\//i.test(url)) throw new Error("影像地址必须以 http:// 或 https:// 开头");
  if (config.type === "arcgis") {
    url = url.replace(/\/$/, "");
    if (!/\/tile\/\{z\}\/\{y\}\/\{x\}/i.test(url)) url += "/tile/{z}/{y}/{x}";
  } else {
    if (!url.includes("{z}") || !url.includes("{x}") || (!url.includes("{y}") && !url.includes("{reverseY}"))) {
      throw new Error("瓦片地址必须包含 {z}、{x}、{y} 占位符");
    }
    if (config.type === "tms" && !url.includes("{reverseY}")) url = url.replace("{y}", "{reverseY}");
  }
  return url;
}

function monitorBasemap(provider: ImageryProvider, label: string) {
  provider.errorEvent.addEventListener(() => {
    const now = Date.now();
    if (now - lastBasemapErrorNotice < 5000) return;
    lastBasemapErrorNotice = now;
    toast(`${label}瓦片暂时无法取得，系统会保留已加载的上一级影像`, true);
  });
  return provider;
}

function retireBasemapLayer(layer: ImageryLayer, onRetired?: () => void) {
  if (!layer.isDestroyed()) {
    layer.alpha = 0;
    if (tileImageryReleasePatched) layer.show = false;
  }

  // Removing an imagery layer while the globe is traversing its tiles can
  // release the same TileImagery twice. Retire it just after a completed frame;
  // the timeout is only a background-tab fallback.
  let finished = false;
  let removePostRender: (() => void) | undefined;
  let fallbackTimer = 0;
  const finish = () => {
    if (finished) return;
    finished = true;
    removePostRender?.();
    window.clearTimeout(fallbackTimer);
    try {
      if (!layer.isDestroyed() && viewer.imageryLayers.contains(layer)) viewer.imageryLayers.remove(layer, true);
    } catch (error) {
      if (!/object was destroyed|destroy\(\) was called/i.test(String(error))) console.warn("[Basemap] Layer retirement failed", error);
    } finally {
      if (onRetired) window.setTimeout(onRetired, 0);
    }
  };
  removePostRender = viewer.scene.postRender.addEventListener(finish);
  fallbackTimer = window.setTimeout(finish, 750);
  viewer.scene.requestRender();
}

function cacheBasemapLayer(key: string, create: () => ImageryProvider, replace = false, onRetired?: () => void) {
  let existing = basemapLayers.get(key);
  if (existing?.isDestroyed()) {
    basemapLayers.delete(key);
    existing = undefined;
  }
  if (!replace && existing) return;

  const nextLayer = viewer.imageryLayers.addImageryProvider(create());
  basemapLayers.set(key, nextLayer);
  if (existing) retireBasemapLayer(existing, onRetired);
  else if (onRetired) queueMicrotask(onRetired);
}

function cacheDynamicBasemap(key: "custom" | "local", provider: ImageryProvider, onRetired?: () => void) {
  const existing = basemapLayers.get(key);
  const sameProvider = existing && !existing.isDestroyed() && existing.imageryProvider === provider;
  cacheBasemapLayer(key, () => provider, Boolean(existing && !sameProvider), onRetired);
}

function replaceLocalImagery(result: LocalImageryResult) {
  const previous = localImagery;
  try {
    cacheDynamicBasemap("local", result.provider, previous && previous !== result ? previous.dispose : undefined);
  } catch (error) {
    result.dispose();
    throw error;
  }
  localImagery = result;
  setBasemap("local");
  refreshPresentationBasemapOptions();
}

function clearLocalImagery(): void {
  const previous = localImagery, layer = basemapLayers.get("local");
  localImagery = null; basemapLayers.delete("local");
  if (layer) retireBasemapLayer(layer, previous?.dispose);
  else previous?.dispose();
  if (presentationBasemapKey === "local") setBasemap("satellite", true);
  refreshPresentationBasemapOptions();
  if (digitalTwinSyncReady) scheduleDigitalTwinSync();
}

function setBasemap(kind: string, presentation = false) {
  if (kind === "street") {
    cacheBasemapLayer("street", () => monitorBasemap(new UrlTemplateImageryProvider({
      url: "/__basemap/osm/{z}/{y}/{x}",
      credit: "Tiles © Esri; © OpenStreetMap contributors",
      maximumLevel: 19,
    }), "街道底图"));
  } else if (kind === "satellite") {
    cacheBasemapLayer("satellite", () => monitorBasemap(new UrlTemplateImageryProvider({
      url: "/__basemap/esri/{z}/{y}/{x}",
      credit: "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      maximumLevel: 19,
      tileDiscardPolicy: new UnavailableMapTileDiscardPolicy(),
    }), "卫星底图"));
  } else if (kind === "custom") {
    const config = savedCustomBasemap();
    if (!config) return;
    const signature = JSON.stringify(config);
    const existing = basemapLayers.get("custom");
    if (signature !== customBasemapSignature || !existing || existing.isDestroyed()) {
      const provider = monitorBasemap(new UrlTemplateImageryProvider({
        url: customBasemapTemplate(config),
        credit: config.credit,
        maximumLevel: Math.max(0, Math.min(30, config.maximumLevel)),
      }), "自定义底图");
      cacheDynamicBasemap("custom", provider);
      customBasemapSignature = signature;
    }
  } else if (kind === "local" && localImagery) {
    cacheDynamicBasemap("local", localImagery.provider);
  } else if (kind !== "none") return;
  // Library restores and saves use the workbench selection, even during a display session.
  if (presentation) presentationBasemapKey = kind;
  else activeBasemapKey = kind;
  applyBasemapVisibility();
  viewer.scene.requestRender();
  if (!presentation && digitalTwinSyncReady) scheduleDigitalTwinSync();
}

function refreshPresentationBasemapOptions() {
  if (!presentationBasemapKey || !scenePresentation) return;
  const options = [...$<HTMLSelectElement>("#basemap").options]
    .filter(option => (option.value !== "local" || localImagery) && (option.value !== "custom" || savedCustomBasemap()))
    .map(option => ({ value: option.value, label: option.label }));
  scenePresentation.setBasemapOptions(presentationBasemapKey, options);
}

function changePresentationBasemap(kind: string) {
  try { setBasemap(kind, true); }
  catch (error) { toast(error instanceof Error ? error.message : String(error), true); }
  refreshPresentationBasemapOptions();
}

function setPresentationBasemapOpen(open: boolean) {
  if (open) changePresentationBasemap("satellite");
  else {
    presentationBasemapKey = undefined;
    if (activeBasemapKey === "street" && !basemapLayers.has("street")) setBasemap("street");
    else {
      applyBasemapVisibility();
      viewer.scene.requestRender();
    }
  }
}
const startOnDisplay = new URLSearchParams(window.location.search).get("screen") === "display";
// A direct display launch can defer the workbench's default street provider until return.
if (startOnDisplay) activeBasemapKey = "street";
else setBasemap("street");
viewer.scene.globe.baseColor = Color.fromCssColorString("#17243a");
viewer.scene.globe.depthTestAgainstTerrain = true;
// Request the next globe/imagery level sooner than Cesium's default. This is
// especially visible on high-DPI screens and prevents satellite tiles from
// looking soft while the camera is already close to the ground.
viewer.scene.globe.maximumScreenSpaceError = 1.5;
viewer.scene.globe.tileCacheSize = 160;
viewer.scene.fog.enabled = true;
viewer.camera.setView({ destination: Cartesian3.fromDegrees(105, 35, 18_000_000) });

const imports: ImportRecord[] = [];
const cadLoads = new CadLoadRegistry(() => {
  renderLayerDirectory(); scheduleSceneDisplay(); projectLibrary?.render();
});
let safetyWorkspace: SafetyWorkspace | undefined;
let safetyWorkspaceLoading: Promise<SafetyWorkspace> | undefined;
let managementWorkspace: ManagementWorkspace | undefined;
let managementWorkspaceLoading: Promise<ManagementWorkspace> | undefined;
let recordingContextPending = true;
let sceneLibraryContextFingerprint = '', sceneLibraryContextRevision = 0;
let projectLibrary: SceneLibrary | undefined;
let videoModelOverlay: VideoModelOverlay | undefined;
let photogrammetryEditor: PhotogrammetryEditor | undefined;
let photogrammetryEditContext: string | undefined;
let photogrammetryContextFingerprint = '', photogrammetryContextRevision = 0;
const tilesetSourceIds = new Map<string, string>();
const modelQualityTrackers = new Map<string, ModelQualityTracker>();
const modelQualityResources = new Map<Cesium3DTileset, ModelQualityTracker>();
const modelQualitySubscribers = new Set<() => void>();
let modelQualityNotifyTimer: ReturnType<typeof setTimeout> | undefined;
function getModelQualityStates(): ModelQualityState[] { return [...modelQualityTrackers.values()].map(tracker => tracker.getState()); }
function subscribeModelQuality(listener: () => void): () => void { modelQualitySubscribers.add(listener); return () => { modelQualitySubscribers.delete(listener); }; }
function updateModelQualityIndicators(): void {
  const states = getModelQualityStates();
  const summary = document.querySelector<HTMLElement>("#tilesQualityStatus");
  if (summary) summary.textContent = states.length ? states.map(state => `${state.name}：${state.label}；目标 SSE ${state.targetScreenSpaceError}，网络 ${state.pendingRequests} / 解析 ${state.processingTiles}${state.failedTileCount ? `；失败 ${state.failedTileCount}` : ""}`).join("\n") : "尚未加载倾斜摄影。";
  for (const row of document.querySelectorAll<HTMLElement>("#layers .layer-row")) {
    const status = row.querySelector<HTMLElement>(".layer-quality-status"), state = states.find(entry => entry.modelId === row.dataset.id);
    if (status && state) { status.textContent = state.label; status.title = `${state.label}；目标 SSE ${state.targetScreenSpaceError}；${state.limitation}`; }
  }
  for (const listener of modelQualitySubscribers) listener();
}
function scheduleModelQualityIndicators(): void {
  if (modelQualityNotifyTimer !== undefined) return;
  modelQualityNotifyTimer = setTimeout(() => { modelQualityNotifyTimer = undefined; updateModelQualityIndicators(); }, 150);
}
function trackModelQuality(id: string, name: string, tileset: Cesium3DTileset, initialCoarse = false): ModelQualityTracker {
  const existing = modelQualityResources.get(tileset); if (existing) return existing;
  const saved = projectLibrary?.records.get(id)?.settings;
  const target = initialCoarse ? Math.max(.5, numeric("#tilesSse", 4)) : saved?.tiles?.maximumScreenSpaceError ?? tileset.maximumScreenSpaceError;
  const quality = saved?.quality ?? (initialCoarse ? selectedTilesQuality() : target === 12 ? "balanced" : target === 4 ? "high" : target === 1 ? "ultra" : "custom");
  const tracker = new ModelQualityTracker({ modelId: id, name, tileset, scene: viewer.scene, camera: viewer.camera,
    quality, targetScreenSpaceError: target, initialCoarse, onInitialReady: () => {
      configureTilesetQuality(tileset); toast("倾斜摄影首屏已加载，正在继续追踪当前视角细节");
    }, onChange: scheduleModelQualityIndicators });
  modelQualityTrackers.set(id, tracker); modelQualityResources.set(tileset, tracker); return tracker;
}
function disposeModelQuality(id: string, tileset: Cesium3DTileset): void {
  modelQualityTrackers.get(id)?.dispose(); modelQualityTrackers.delete(id); modelQualityResources.delete(tileset);
  scheduleModelQualityIndicators();
}
let selectedCad: File | null = null;
let selectedGis: File | null = null;
let selectedModelFile: File | null = null;
let generatedCadImport: { name: string; blob: Blob } | null = null;
let cadLoadBusy = false;
let cadLoadController: AbortController | null = null;

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const value = (selector: string) => $<HTMLInputElement>(selector).value;
const numeric = (selector: string, fallback = 0) => {
  const parsed = Number(value(selector));
  return Number.isFinite(parsed) ? parsed : fallback;
};

function setStatus(message: string) { $("#status").textContent = message; }
function toast(message: string, error = false) {
  const element = $("#toast");
  element.textContent = message;
  element.className = error ? "show error" : "show";
  window.setTimeout(() => { element.className = ""; }, 3600);
}

// Owners register after construction. Both AR systems share these leases.
const sceneEffectsCoordinator = new SceneEffectsCoordinator();
function acquireArSceneEffects(): () => void {
  if (photogrammetryEditor && !photogrammetryEditor.cancel()) throw new Error('摄影位置正在保存，请完成后再进入 AR。');
  return sceneEffectsCoordinator.acquire();
}
const videoArFusion = new VideoArFusion(viewer, toast, setStatus, {
  suspendExternalSceneEffects: acquireArSceneEffects,
  onReplayInputChanged: () => projectLibrary?.invalidatePendingVideoRestore(),
});
videoArFusion.onGetProjectionModels = () => imports.filter(item => item.kind === "3D Tiles").map(item => {
  const tileset = item.resource as Cesium3DTileset;
  return { id: item.id, name: item.name, visible: item.visible, runtimeVisible: tileset.show,
    modelMatrix: Matrix4.toArray(tileset.modelMatrix), maximumScreenSpaceError: tileset.maximumScreenSpaceError,
    savedRecord: projectLibrary?.projectionModelRecord(item.id) ?? null,
    quality: modelQualityTrackers.get(item.id)?.getState() ?? null,
    versionEvidence: "local record revision and current transform; model content hash not verified" };
});
videoArFusion.onShowProjectionModels = () => {
  const models = imports.filter(item => item.kind === "3D Tiles");
  for (const item of models) if (!item.visible) setImportVisibility(item, true, { silent: true, deferRender: true });
  renderLayers(); viewer.scene.requestRender();
  return models.length;
};

function updateModelTools(item: EditableModel | null, mode: EditMode, editing = false, transformChanged = false) {
  $("#modelTools").classList.toggle("hidden", !item || !editing || !!videoModelOverlay?.active);
  $("#modelRotationControls").hidden = mode !== "rotate";
  document.querySelectorAll<HTMLButtonElement>("[data-edit-mode]").forEach((button) => button.classList.toggle("active", button.dataset.editMode === mode));
  if (!item || videoModelOverlay?.active) return;
  if (transformChanged && canEditModel()) {
    videoArFusion.invalidateProjection("model-transform-changed");
    projectLibrary?.queueUpdate(item.id, { settings: {
      matrix: Matrix4.toArray(item.model.modelMatrix), scale: item.model.scale,
      editor: { baseMatrix: Matrix4.toArray(item.baseMatrix), center: [item.center.x, item.center.y, item.center.z],
        east: item.east, north: item.north, up: item.up, heading: item.heading },
    } });
  }
  $("#editingModelName").textContent = item.name;
  for (const [selector, number] of Object.entries({modelEditEast:item.east,modelEditNorth:item.north,modelEditUp:item.up,modelEditHeading:CesiumMath.toDegrees(item.heading)})) {
    const input=$<HTMLInputElement>(`#${selector}`); if(document.activeElement!==input)input.value=String(Number(number.toFixed(4)));
  }
  viewer.scene.requestRender();
  $("#modelTransformReadout").textContent = `东 ${item.east.toFixed(2)}m · 北 ${item.north.toFixed(2)}m · 高 ${item.up.toFixed(2)}m · 旋转 ${CesiumMath.toDegrees(item.heading).toFixed(2)}°`;
}

const modelEditor = new ModelEditor(viewer, updateModelTools);
const modelAppearancePanel = new ModelAppearancePanel(document.body, {
  onChange: (id, settings) => {
    const item = imports.find(candidate => candidate.id === id && candidate.kind === "Model");
    if (!item || !canEditModel() || !isImportAllowed(item) || videoModelOverlay?.active || (item.resource as Model).isDestroyed()) {
      modelAppearancePanel.close(); throw new Error("模型当前不可编辑，请返回场景后重新选择");
    }
    applyModelAppearance(item.resource as Model, settings);
    projectLibrary?.queueUpdate(id, { settings: { appearance: settings } });
    viewer.scene.requestRender();
  },
  onError: message => toast(message, true),
});
onPageDispose(() => { modelEditor.destroy(); modelAppearancePanel.dispose(); });
let resumeVideoOverlayInteractions: (() => void) | undefined;
videoModelOverlay = new VideoModelOverlay(viewer, {
  suspendExternalSceneEffects: acquireArSceneEffects,
  onReplayInputChanged: () => projectLibrary?.invalidatePendingVideoRestore(),
  captureReplaySelectionGuard: () => projectLibrary?.captureVideoSelectionGuard() ?? (() => true),
  canAccessVideo: () => isLibraryRecordAllowed({ kind: "Drone Video" }),
  getImports: () => imports.filter(isImportAllowed),
  getRecord: id => {
    const record = projectLibrary?.records.get(id);
    return record && isLibraryRecordAllowed(record) ? record : undefined;
  },
  notify: toast,
  onEnter: () => {
    modelEditor.endEditing();
    modelAppearancePanel.close();
    temporaryWorks?.close();
    for (const plan of temporaryWorks?.getDisplayItems() ?? []) temporaryWorks?.setPlanVisible(plan.id, false);
    gaussianSplats?.setSuspended(true);
    videoArFusion.setPanelActive(false);
    videoArFusion.clear();
    viewer.camera.cancelFlight();
    const restores: Array<() => void> = [];
    const resume = () => {
      for (const restore of restores.splice(0).reverse()) {
        try { restore(); } catch (error) { console.warn("[CC video overlay] Interaction restore failed", error); }
      }
    };
    try {
      restores.push(modelEditor.suspendInteractions());
      const resumeMarkup = markupTools?.suspendInteractions();
      if (resumeMarkup) restores.push(resumeMarkup);
      resumeVideoOverlayInteractions = resume;
    } catch (error) { resume(); throw error; }
  },
  onExit: () => {
    resumeVideoOverlayInteractions?.(); resumeVideoOverlayInteractions = undefined;
    if (typeof gaussianSplats !== 'undefined') gaussianSplats?.setSuspended(false);
    applySceneDisplay(sceneDisplayOverrides, sceneDisplayPanel?.labelsVisible ?? true);
    projectLibrary?.saveView();
    viewer.scene.requestRender();
  },
});
projectLibrary = new SceneLibrary({
  viewer, getImports: () => imports, addImport, removeImport, modelEditor, cadLoads,
  waitForModelReady, cacheGisBoundingSphere, replaceImagery: replaceLocalImagery, clearImagery: clearLocalImagery,
  removeVideoCache: id => videoModelOverlay!.removeSavedCache(id),
  reconcileDeletedVideoCaches: ids => videoModelOverlay!.reconcileDeletedCaches(ids),
  setBasemap, getBasemap: () => activeBasemapKey, notify: toast,
  restoreVideo: async (files, settings, recordId, checkCurrent) => {
    checkCurrent?.();
    if (!isLibraryRecordAllowed({ kind: "Drone Video" })) throw new Error("当前账号没有录像权限，融合方案已保留");
    if ((settings as SavedVideoOverlaySettings)?.mode === "cc-overlay") {
      videoArFusion.setPanelActive(false); videoArFusion.clear();
      await videoModelOverlay!.restoreReplay(files, settings as SavedVideoOverlaySettings, recordId, checkCurrent);
      checkCurrent?.();
    } else {
      videoModelOverlay!.clear();
      await videoArFusion.restoreReplay(files, settings as SavedReplaySettings, checkCurrent);
      checkCurrent?.();
      videoArFusion.setPanelActive(false);
    }
  },
  clearVideo: () => { videoModelOverlay!.clear(); videoArFusion.clear(); },
  shouldSaveView: () => !videoModelOverlay?.active,
  getActorId: () => managementWorkspace?.ui.getSnapshot()?.session.userId,
  getProjectId: () => managementWorkspace?.getWorkbenchSceneContext().projectId,
  canReadRecord: isLibraryRecordAllowed,
  canEditRecord: record => isLibraryRecordAllowed(record) && (record.kind === 'Model' || record.kind === '3D Tiles'
    ? canEditModel() : !!managementWorkspace?.ui.getSnapshot()?.session.permissions.includes('admin')),
  prepareStartup: async () => {
    const workspace = await ensureManagementWorkspace();
    await workspace.ready;
    renderWorkbenchMachinery();
  },
  canEditPhotogrammetry: record => record.kind === '3D Tiles' && canEditPhotogrammetry(),
  getPhotogrammetryContextKey,
  getContextKey: getSceneLibraryContextKey,
  prepareRecordDeletion: id => {
    const display = sceneDisplayPanel?.prepareItemDeletion(`layer:${id}`), contact = modelContactOcclusion?.prepareDeletion(id);
    return () => { contact?.(); display?.(); };
  },
  libraryChanged: () => { renderVideoOverlaySchemes(); scheduleSceneDisplay(); },
  layersChanged: renderLayers,
});
photogrammetryEditor = new PhotogrammetryEditor(viewer, document.body, {
  isValid: (id, tileset) => {
    const item = imports.find(candidate => candidate.id === id && candidate.kind === '3D Tiles' && candidate.resource === tileset);
    return !!item && !tileset.isDestroyed() && isImportDisplayed(item) && canEditPhotogrammetry()
      && photogrammetryEditContext === getPhotogrammetryContextKey() && projectLibrary?.records.has(id) === true;
  },
  acquire: () => {
    const restores: Array<() => void> = [];
    const release = () => { for (const restore of restores.splice(0).reverse()) { try { restore(); } catch (error) { console.warn('[Photography editor] Restore failed', error); } } };
    try {
      restores.push(sceneEffectsCoordinator.acquire());
      restores.push(modelEditor.suspendInteractions());
      const markup = markupTools?.suspendInteractions(); if (markup) restores.push(markup);
      return release;
    } catch (error) { release(); throw error; }
  },
  save: (id, state, matrix) => projectLibrary!.commitPhotogrammetryTransform(id, Matrix4.toArray(matrix), state),
  onCommitted: id => {
    modelQualityTrackers.get(id)?.invalidateView();
    videoArFusion.invalidateProjection('photogrammetry-transform-changed');
    renderLayers(); viewer.scene.requestRender();
  },
  notify: toast,
});
onPageDispose(() => photogrammetryEditor?.dispose());
// Keep a failed first-save ID associated with these files. Retrying from the AR
// panel must recover the same upload/record, including a lost success response.
let videoOverlaySaveDraft: { id: string; files: Record<string, File> } | undefined;
videoModelOverlay.onSave = async (snapshot, existingId, reportProgress) => {
  await projectLibrary!.ready;
  if (!isLibraryRecordAllowed({ kind: "Drone Video" })) throw new Error("当前账号没有录像权限，方案草稿已保留");
  // Preserve File identity for saved frame manifests, including older manifests
  // that bind to the source timestamp rather than a content fingerprint.
  const settings = { ...snapshot.settings, fileMetadata: Object.fromEntries(Object.entries(snapshot.files).map(([slot, file]) => [slot,
    { name: file.name, size: file.size, lastModified: file.lastModified, type: file.type }])) };
  if (existingId) {
    reportProgress?.({ phase: "committing", loaded: 0, total: 0 });
    await projectLibrary!.updateVideoOverlaySettings(existingId, settings, snapshot.files.pos);
    return existingId;
  }
  const previous = videoOverlaySaveDraft;
  const retrying = !!previous && Object.keys(previous.files).length === Object.keys(snapshot.files).length
    && Object.entries(snapshot.files).every(([slot, file]) => previous.files[slot] === file);
  const id = retrying && previous ? previous.id : crypto.randomUUID();
  videoOverlaySaveDraft = { id, files: { ...snapshot.files } };
  if (projectLibrary!.records.has(id)) {
    await projectLibrary!.updateVideoOverlaySettings(id, settings, snapshot.files.pos);
  } else {
    const files = Object.fromEntries(Object.entries(snapshot.files).map(([slot, file]) => [slot, { name: file.name, blob: file }]));
    await projectLibrary!.save(id, snapshot.name, "Drone Video",
      { video: settings as unknown as Record<string, unknown> }, files, undefined, reportProgress);
    // SceneLibrary may recover the previous successful PUT after a lost response;
    // persist any subsequent edits before reporting this retry as saved.
    if (retrying) await projectLibrary!.updateVideoOverlaySettings(id, settings, snapshot.files.pos);
  }
  if (videoOverlaySaveDraft?.id === id) videoOverlaySaveDraft = undefined;
  return id;
};
videoModelOverlay.onSaved = id => projectLibrary!.markVideo(id);
let videoSchemeActionBusy = false;
function renderVideoOverlaySchemes(): void {
  const select = document.querySelector<HTMLSelectElement>("#ccSchemeList");
  if (!select) return;
  const previous = select.value, schemes = projectLibrary?.listVideoOverlaySchemes() ?? [];
  select.replaceChildren(new Option(schemes.length ? "选择已保存的融合方案" : "尚无已保存的融合方案", ""));
  for (const scheme of schemes) select.add(new Option(`${scheme.name}${scheme.saving ? " · 正在保存" : scheme.error ? " · 需重试" : ""}`, scheme.id));
  const selected = schemes.some(scheme => scheme.id === previous) ? previous : projectLibrary?.activeVideoRecordId;
  select.value = selected && schemes.some(scheme => scheme.id === selected) ? selected : "";
  select.disabled = videoSchemeActionBusy;
  for (const id of ["ccSchemeOpen", "ccSchemeCopy", "ccSchemeDelete"]) {
    const button = document.querySelector<HTMLButtonElement>(`#${id}`); if (button) button.disabled = videoSchemeActionBusy || !select.value;
  }
  const refresh = document.querySelector<HTMLButtonElement>("#ccSchemeRefresh"); if (refresh) refresh.disabled = videoSchemeActionBusy;
}
async function openVideoOverlayScheme(copy: boolean): Promise<void> {
  const id = document.querySelector<HTMLSelectElement>("#ccSchemeList")?.value;
  if (!id || videoSchemeActionBusy) return;
  videoSchemeActionBusy = true; renderVideoOverlaySchemes();
  const isCurrentSelection = projectLibrary!.captureVideoSelectionGuard();
  try {
    videoModelOverlay?.setPanelActive(false);
    await videoModelOverlay?.flushPendingSave();
    if (!isCurrentSelection()) throw new DOMException('资料选择或项目已变化，已取消打开旧方案', 'AbortError');
    const scheme = projectLibrary!.listVideoOverlaySchemes().find(item => item.id === id);
    await projectLibrary!.openVideoOverlayScheme(id, copy ? { asCopy: true, name: `${(scheme?.name ?? "融合方案").slice(0, 490)} · 副本` } : {});
    document.querySelector<HTMLButtonElement>('.tab[data-tab="videoar"]')?.click();
    toast(copy ? "已载入新方案副本；可修改名称，开始融合后自动保存" : "融合方案已打开，点击开始融合继续");
  } catch (error) { toast(error instanceof Error ? error.message : String(error), true); }
  finally { videoSchemeActionBusy = false; renderVideoOverlaySchemes(); }
}
document.getElementById("ccSchemeList")?.addEventListener("change", renderVideoOverlaySchemes);
document.getElementById("ccSchemeOpen")?.addEventListener("click", () => { void openVideoOverlayScheme(false); });
document.getElementById("ccSchemeCopy")?.addEventListener("click", () => { void openVideoOverlayScheme(true); });
async function deleteVideoOverlayScheme(): Promise<void> {
  const id = document.querySelector<HTMLSelectElement>("#ccSchemeList")?.value;
  if (!id || videoSchemeActionBusy) return;
  videoSchemeActionBusy = true; renderVideoOverlaySchemes();
  try {
    videoModelOverlay?.setPanelActive(false);
    // Drain autosave before deleting, so an in-flight first upload cannot recreate it.
    await videoModelOverlay?.flushPendingSave();
    const scheme = projectLibrary!.listVideoOverlaySchemes().find(item => item.id === id);
    if (!scheme) throw new Error("方案已不存在，请刷新列表");
    if (await projectLibrary!.delete(id)) toast("融合方案已删除");
  } catch (error) { toast(error instanceof Error ? error.message : String(error), true); }
  finally { videoSchemeActionBusy = false; renderVideoOverlaySchemes(); }
}
document.getElementById("ccSchemeDelete")?.addEventListener("click", () => { void deleteVideoOverlayScheme(); });
document.getElementById("ccSchemeRefresh")?.addEventListener("click", () => {
  if (videoSchemeActionBusy) return;
  videoSchemeActionBusy = true; renderVideoOverlaySchemes();
  void projectLibrary!.ready.then(() => projectLibrary!.refreshVideoOverlaySchemes()).catch(error => toast(error instanceof Error ? error.message : String(error), true))
    .finally(() => { videoSchemeActionBusy = false; renderVideoOverlaySchemes(); });
});
videoArFusion.onReplaySettingsChanged = (controls, sessions, requireSaved) => projectLibrary?.updateVideoControls(controls, sessions, requireSaved);
videoArFusion.onReplayLoaded = async (snapshot, isCurrentInput) => {
  const isCurrentSelection = projectLibrary!.captureVideoSelectionGuard();
  await projectLibrary!.ready;
  if (!isCurrentInput() || !isCurrentSelection()) return false;
  const files = Object.fromEntries(Object.entries(snapshot.files).map(([slot, file]) => [slot, { name: file.name, blob: file }]));
  const saved = await projectLibrary!.save(crypto.randomUUID(), snapshot.name, "Drone Video",
    { video: snapshot.settings as unknown as Record<string, unknown> }, files);
  // The persisted record remains available; only the still-current input may
  // become active or invalidate a pending library selection.
  if (!isCurrentInput() || !isCurrentSelection()) return false;
  projectLibrary!.markVideo(saved.id);
  return true;
};
function showCustomBasemapPanel() {
  const config = savedCustomBasemap();
  if (config) {
    $<HTMLSelectElement>("#customBasemapType").value = config.type;
    $<HTMLInputElement>("#customBasemapUrl").value = config.url;
    $<HTMLInputElement>("#customBasemapMaxLevel").value = String(config.maximumLevel);
    $<HTMLInputElement>("#customBasemapCredit").value = config.credit;
  }
  $("#customBasemapPanel").classList.remove("hidden");
}

function showLocalBasemapPanel() {
  $("#customBasemapPanel").classList.add("hidden");
  $("#localBasemapPanel").classList.remove("hidden");
}

$("#basemap").addEventListener("change", () => {
  const kind = value("#basemap");
  if (kind === "custom" && !savedCustomBasemap()) {
    showCustomBasemapPanel();
    return;
  }
  if (kind === "local" && !localImagery) {
    showLocalBasemapPanel();
    return;
  }
  try { setBasemap(kind); }
  catch (error) { toast(error instanceof Error ? error.message : "底图加载失败", true); }
});
$("#configureBasemap").addEventListener("click", () => value("#basemap") === "local" ? showLocalBasemapPanel() : showCustomBasemapPanel());
$("#closeBasemapPanel").addEventListener("click", () => $("#customBasemapPanel").classList.add("hidden"));
$("#closeLocalBasemapPanel").addEventListener("click", () => $("#localBasemapPanel").classList.add("hidden"));
$("#customBasemapType").addEventListener("change", () => {
  const type = value("#customBasemapType");
  $("#customBasemapHint").textContent = type === "arcgis" ? "填写以 MapServer 结尾的服务地址，页面会自动补全瓦片路径。" : type === "tms" ? "TMS 地址填写 {z}/{x}/{y}，页面会自动反转 Y。" : "XYZ 地址需包含 {z}、{x}、{y}；也支持 {s} 子域占位符。";
});
$("#applyCustomBasemap").addEventListener("click", () => {
  const config: CustomBasemap = {
    type: value("#customBasemapType") as CustomBasemap["type"],
    url: value("#customBasemapUrl").trim(),
    maximumLevel: numeric("#customBasemapMaxLevel", 19),
    credit: value("#customBasemapCredit").trim() || "自定义影像",
  };
  try {
    customBasemapTemplate(config);
    localStorage.setItem(CUSTOM_BASEMAP_KEY, JSON.stringify(config));
    $<HTMLSelectElement>("#basemap").value = "custom";
    setBasemap("custom");
    $("#customBasemapPanel").classList.add("hidden");
    toast("自定义卫星底图已保存并应用");
  } catch (error) { toast(error instanceof Error ? error.message : "卫星底图配置无效", true); }
});
$("#localBasemapFile").addEventListener("change", () => {
  selectedLocalImageryFile = $<HTMLInputElement>("#localBasemapFile").files?.[0] ?? null;
  if (!selectedLocalImageryFile) return;
  lyrTileChoices = [];
  $("#lyrHistoryField").classList.add("hidden");
  $("#localBasemapSelection").textContent = `${selectedLocalImageryFile.name} · ${(selectedLocalImageryFile.size / 1024 / 1024).toFixed(2)} MB`;
  $("#localImageBounds").classList.toggle("hidden", /\.(mbtiles|tiff?|lyrx?)$/i.test(selectedLocalImageryFile.name));
});
$("#applyLocalBasemap").addEventListener("click", async () => {
  await projectLibrary?.ready;
  if (!selectedLocalImageryFile) return toast("请先选择已下载的影像文件", true);
  try {
    setStatus("正在读取本地卫星影像…");
    let sourceFile = selectedLocalImageryFile;
    let sourceBounds = {
      west: numeric("#localWest"), south: numeric("#localSouth"), east: numeric("#localEast"), north: numeric("#localNorth"),
    };
    if (/\.lyrx?$/i.test(sourceFile.name)) {
      if (sourceFile.name.toLowerCase().endsWith(".lyrx")) throw new Error("LYRX 需要解析其引用路径；请另存为旧版 LYR，或直接选择其引用的 GeoTIFF/影像文件");
      if (!lyrTileChoices.length) {
        const response = await fetch(`/__local_imagery/lyr?name=${encodeURIComponent(sourceFile.name)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: sourceFile });
        const inspected = await response.json() as { error?: string; kind?: string; name?: string; url?: string; extension?: string; bounds?: typeof sourceBounds; choices?: typeof lyrTileChoices };
        if (!response.ok) throw new Error(inspected.error || "LYR 解析失败");
        if (inspected.kind === "tiles" && inspected.choices?.length) {
          lyrTileChoices = inspected.choices;
          $<HTMLSelectElement>("#lyrHistoryChoice").innerHTML = lyrTileChoices.map((choice) => `<option value="${choice.id}">${choice.label}</option>`).join("");
          $("#lyrHistoryField").classList.remove("hidden");
          setStatus("Cesium 已就绪");
          toast(`已识别 ${lyrTileChoices.length} 个历史卫星影像版本，请选择版本后再次点击“读取并应用”`);
          return;
        }
        if (!inspected.url || !inspected.bounds) throw new Error(inspected.error || "LYR 没有可加载的栅格影像");
        sourceBounds = inspected.bounds;
        sourceFile = new File([await fetch(inspected.url).then((item) => item.blob())], `${inspected.name || sourceFile.name}${inspected.extension || ""}`, { type: "application/octet-stream" });
      } else {
        const selected = lyrTileChoices.find((choice) => choice.id === value("#lyrHistoryChoice")) ?? lyrTileChoices[0];
        const provider = new UrlTemplateImageryProvider({
          url: selected.url,
          maximumLevel: 23,
          credit: "Esri World Imagery Wayback",
          tileDiscardPolicy: new UnavailableMapTileDiscardPolicy(),
        });
        const result: LocalImageryResult = { provider, name: selected.label, rectangle: provider.rectangle, details: "LYR 历史影像瓦片", dispose: () => undefined };
        const saved = await projectLibrary!.save(crypto.randomUUID(), selected.label, "Imagery", { imageryUrl: selected.url },
          { source: { name: sourceFile.name, blob: sourceFile } });
        replaceLocalImagery(result);
        projectLibrary!.markImagery(saved.id);
        $<HTMLSelectElement>("#basemap").value = "local";
        $("#localBasemapPanel").classList.add("hidden");
        toast(`历史卫星底图已加载：${selected.label}`);
        return;
      }
    }
    const result = await loadLocalImagery(sourceFile, sourceBounds);
    let saved;
    try {
      saved = await projectLibrary!.save(crypto.randomUUID(), result.name, "Imagery", { bounds: sourceBounds },
        { source: { name: sourceFile.name, blob: sourceFile } });
    } catch (error) { result.dispose(); throw error; }
    replaceLocalImagery(result);
    projectLibrary!.markImagery(saved.id);
    $<HTMLSelectElement>("#basemap").value = "local";
    $("#localBasemapPanel").classList.add("hidden");
    viewer.camera.flyTo({ destination: result.rectangle, duration: 1.2 });
    toast(`本地底图已加载：${result.name}（${result.details}）`);
  } catch (error) { toast(error instanceof Error ? error.message : "本地影像读取失败", true); }
  finally { setStatus("Cesium 已就绪"); }
});
document.querySelectorAll<HTMLButtonElement>("[data-edit-mode]").forEach((button) => button.addEventListener("click", () => modelEditor.setMode(button.dataset.editMode as EditMode)));
$("#resetModelTransform").addEventListener("click", () => modelEditor.reset());
$("#finishModelEditing").addEventListener("click", () => modelEditor.endEditing());
document.querySelectorAll<HTMLButtonElement>("[data-model-rotate]").forEach(button => button.addEventListener("click", event => {
  if (modelLoadBusy) return;
  modelEditor.rotateByDegrees(Number(button.dataset.modelRotate) * (event.shiftKey ? 0.1 : 1));
}));
window.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.isComposing || modelPlacementPending || modelLoadBusy) return;
  if (engineeringComponents?.panel.isOpen) engineeringComponents.close();
  if (modelEditor.isEditing) modelEditor.endEditing();
});

function canEditModel(): boolean {
  return managementWorkspace?.canEditSceneLibraryModels() === true;
}
function beginModelEditing(item: ImportRecord): void {
  if (!canEditModel()) { toast('当前账号只能查看工程模型，不能保存位置。', true); return; }
  if (photogrammetryEditor && !photogrammetryEditor.cancel()) { toast('请等待摄影位置保存完成。', true); return; }
  surfaceEdits?.close();
  engineeringComponents?.close();
  if (modelLoadBusy || videoModelOverlay?.active || !isImportAllowed(item) || item.kind !== "Model") return;
  if (!isImportDisplayed(item)) { toast("请先显示模型，再调整位置", true); return; }
  modelAppearancePanel.close();
  modelEditor.beginEditing(item.id);
}

function canEditPhotogrammetry(): boolean {
  return isLibraryRecordAllowed({ kind: '3D Tiles' }) && canEditModel();
}

function finishPhotogrammetryPreview(): boolean {
  if (!photogrammetryEditor || photogrammetryEditor.cancel()) return true;
  toast('摄影位置正在保存，请完成后再切换工具。', true); return false;
}

function beginPhotogrammetryEditing(item: ImportRecord): void {
  if (item.kind !== '3D Tiles' || !imports.includes(item) || !canEditPhotogrammetry()) { toast('当前账号没有摄影位置编辑权限。', true); return; }
  if (!isImportDisplayed(item)) { toast('请先显示摄影模型，再调整位置。', true); return; }
  if (modelLoadBusy || modelPlacementPending || photogrammetryEditor?.busy) { toast('请先完成当前模型操作。', true); return; }
  if (temporaryWorks?.close() === false) return;
  if (photogrammetryEditor && !photogrammetryEditor.cancel()) return;
  if (gaussianSplats && !gaussianSplats.cancelPoseEditor()) { toast('请等待高斯泼溅位置保存完成。', true); return; }
  surfaceEdits?.close(); engineeringComponents?.close(); modelEditor.endEditing(); modelAppearancePanel.close();
  // AR may own a temporary matrix. Recover the map matrix before taking the edit snapshot.
  videoModelOverlay?.setPanelActive(false); videoArFusion.setPanelActive(false);
  photogrammetryEditContext = getPhotogrammetryContextKey();
  try { photogrammetryEditor?.open({ id: item.id, name: item.name, tileset: item.resource as Cesium3DTileset,
    saved: projectLibrary?.records.get(item.id)?.settings.photogrammetryEditor }); }
  catch (error) { toast(error instanceof Error ? error.message : String(error), true); }
}

function openModelAppearance(item: ImportRecord): void {
  if (!canEditModel()) { toast('当前账号只能查看工程模型，不能保存外观。', true); return; }
  if (photogrammetryEditor && !photogrammetryEditor.cancel()) { toast('请等待摄影位置保存完成。', true); return; }
  if (modelLoadBusy || videoModelOverlay?.active || !isImportAllowed(item) || item.kind !== "Model") return;
  if (!isImportDisplayed(item)) { toast("请先显示模型，再调整外观", true); return; }
  modelEditor.endEditing();
  modelAppearancePanel.open({ id: item.id, name: item.name, settings: getModelAppearance(item.resource as Model) });
}

function locateImport(item: ImportRecord) {
  videoModelOverlay?.setPanelActive(false);
  if (item.kind === "Model") viewer.camera.flyToBoundingSphere((item.resource as Model).boundingSphere, { duration: 1.2 });
  else if (item.kind === "CAD" && item.representation === "primitive" && item.boundingSphere) viewer.camera.flyToBoundingSphere(item.boundingSphere, { duration: 1.2 });
  else void viewer.flyTo(item.resource as never);
}

function renderLayers() {
  photogrammetryEditor?.refreshValidity();
  temporaryWorks?.refresh();
  videoModelOverlay?.refreshResources();
  scheduleSceneDisplay();
  projectLibrary?.render();
  safetyWorkspace?.layersChanged();
  if (digitalTwinSyncReady) scheduleDigitalTwinSync();
  scheduleElectronicSandTableRefresh();
  renderLayerDirectory();
}

function renderLayerDirectory() {
  const root = $("#layers");
  const accessible = imports.filter(isImportAllowed);
  const pending = isLibraryRecordAllowed({ kind: 'CAD' }) ? cadLoads.values() : [];
  if (!accessible.length && !pending.length) { root.className = "layers-empty"; root.textContent = "尚未加载工程数据"; return; }
  root.className = "layers-list";
  root.innerHTML = accessible.map((item) => `<div class="layer-row${item.visible ? "" : " layer-hidden"}" data-id="${item.id}" data-visible="${item.visible}"><span class="layer-badge">${item.kind === "CAD" ? "CAD" : item.kind === "GIS" ? "GIS" : item.kind === "Model" ? "MOD" : "3D"}</span><span class="layer-name"></span><button class="visibility" title="${item.visible ? "隐藏图层" : "显示图层"}" aria-label="${item.visible ? "隐藏图层" : "显示图层"}" aria-pressed="${item.visible}">${item.visible ? "◉" : "○"}</button><button class="fly" title="${item.visible ? "定位" : "请先显示图层"}" ${item.visible ? "" : "disabled"}>◎</button><button class="remove" title="移除">×</button></div>`).join("");
  root.querySelectorAll<HTMLElement>(".layer-row").forEach((row) => {
    const item = imports.find((candidate) => candidate.id === row.dataset.id)!;
    const name = row.querySelector<HTMLElement>(".layer-name")!;
    name.textContent = item.name;
    name.title = item.name;
    if (item.kind === "3D Tiles") {
      const status = document.createElement("small"); status.className = "layer-quality-status";
      status.style.display = "block"; status.style.fontSize = "12px";
      status.textContent = modelQualityTrackers.get(item.id)?.getState().label ?? "首屏加载中";
      name.append(status);
      const actions = document.createElement('div'); actions.className = 'layer-model-actions';
      const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = '调整位置';
      edit.disabled = !item.visible || !canEditPhotogrammetry(); edit.addEventListener('click', () => beginPhotogrammetryEditing(item));
      actions.append(edit); row.append(actions);
    }
    row.querySelector(".visibility")?.addEventListener("click", () => setImportVisibility(item, !item.visible));
    row.querySelector(".fly")?.addEventListener("click", () => locateImport(item));
    if (item.kind === "Model") {
      const actions = document.createElement("div"); actions.className = "layer-model-actions";
      const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "调整位置";
      edit.disabled = !item.visible || !canEditModel(); edit.addEventListener("click", () => beginModelEditing(item));
      const appearance = document.createElement("button"); appearance.type = "button"; appearance.textContent = "外观";
      appearance.disabled = !item.visible || !canEditModel(); appearance.addEventListener("click", () => openModelAppearance(item));
      actions.append(edit, appearance); row.append(actions);
    }
    const removeButton = row.querySelector<HTMLButtonElement>(".remove")!;
    removeButton.title = '删除资料及场景对象';
    removeButton.setAttribute('aria-label', `删除资料${item.name}`);
    removeButton.addEventListener("click", async () => {
      removeButton.disabled = true;
      try { await deleteImportedResource(item); }
      catch (error) { toast(error instanceof Error ? error.message : String(error), true); }
      finally { removeButton.disabled = false; }
    });
  });
  for (const load of pending) {
    const row = document.createElement('div'); row.className = 'layer-row'; row.dataset.id = load.id;
    const badge = document.createElement('span'); badge.className = 'layer-badge'; badge.textContent = 'CAD';
    const name = document.createElement('span'); name.className = 'layer-name'; name.textContent = `${load.name} · ${load.status}`;
    const cancel = document.createElement('button'); cancel.textContent = '取消'; cancel.disabled = load.signal.aborted;
    cancel.addEventListener('click', () => cadLoads.get(load.id)?.cancel());
    row.append(badge, name, cancel); root.append(row);
  }
}

/** User deletion must commit the saved record deletion before releasing its scene object. */
async function deleteImportedResource(item: ImportRecord): Promise<boolean> {
  if (photogrammetryEditor?.activeId === item.id && photogrammetryEditor.busy) throw new Error('摄影位置正在保存，请完成后再删除。');
  if (!isImportAllowed(item)) throw new Error('当前账号无法访问此资源');
  if (projectLibrary?.owns(item.id)) return projectLibrary.delete(item.id, true, { throwOnFailure: true });
  if (!imports.includes(item)) return true;
  if (!window.confirm(`删除场景对象“${item.name}”？\n此对象尚无已保存资料；电脑上最初选择的导入文件不受影响。`)) return false;
  const finishDeletion = sceneDisplayPanel?.prepareItemDeletion(`layer:${item.id}`);
  const finishContactDeletion = modelContactOcclusion?.prepareDeletion(item.id);
  removeImport(item);
  finishContactDeletion?.();
  finishDeletion?.();
  return true;
}

function setImportVisibility(item: ImportRecord, visible: boolean, options: { silent?: boolean; deferRender?: boolean } = {}) {
  if (!visible && photogrammetryEditor?.activeId === item.id && !photogrammetryEditor.cancel()) { toast('摄影位置正在保存，请完成后再隐藏。', true); return; }
  item.visible = visible;
  sceneDisplayPanel?.setVisibility([`layer:${item.id}`], visible);
  if (managementWorkspace?.ui.getSnapshot()?.session.permissions.includes('admin')) projectLibrary?.queueUpdate(item.id, { visible });
  if (videoModelOverlay?.active) {
    // Map display preferences are retained; the fusion selection owns live visibility.
    videoModelOverlay.refreshResources();
  } else if (item.kind === "3D Tiles") {
    (item.resource as Cesium3DTileset).show = visible;
    modelQualityTrackers.get(item.id)?.invalidateView();
    videoArFusion.invalidateProjection("model-visibility-changed");
  }
  else if (item.kind === "Model") {
    (item.resource as Model).show = visible;
    if (!visible && modelEditor.getSelected()?.id === item.id) modelEditor.endEditing();
    if (!visible && modelAppearancePanel.activeId === item.id) modelAppearancePanel.close();
  } else {
    (item.resource as { show: boolean }).show = visible;
  }
  viewer.scene.requestRender();
  if (!options.deferRender) renderLayers();
  if (!options.silent) toast(`${item.name} 已${visible ? "显示" : "隐藏"}`);
}

function removeImport(item: ImportRecord) {
  modelContactOcclusion?.detachInstance(item.id);
  engineeringComponents?.detachInstance(item.id);
  if (photogrammetryEditor?.activeId === item.id) { photogrammetryEditContext = undefined; photogrammetryEditor.refreshValidity(); }
  if (modelAppearancePanel.activeId === item.id) modelAppearancePanel.close();
  if(modelEditor.getSelected()?.id===item.id && modelPlacementPending)modelLoadController?.abort();
  modelPlacementBounds.delete(item.id);
  if (item.kind === "3D Tiles") {
    disposeModelQuality(item.id, item.resource as Cesium3DTileset);
    videoArFusion.invalidateProjection("model-removed");
    for (const [source, id] of tilesetSourceIds) if (id === item.id) tilesetSourceIds.delete(source);
    viewer.scene.primitives.remove(item.resource as Cesium3DTileset);
  }
  else if (item.kind === "Model") { modelEditor.remove(item.id); viewer.scene.primitives.remove(item.resource as Model); }
  else if (item.kind === "CAD" && item.representation === "primitive") {
    viewer.scene.primitives.remove(item.resource as PrimitiveCollection);
  }
  else {
    viewer.dataSources.remove(item.resource as never, true);
  }
  const removeIndex = imports.indexOf(item);
  if (removeIndex >= 0) imports.splice(removeIndex, 1);
  renderLayers();
  toast(`已移除 ${item.name}`);
}

function addImport(
  name: string,
  kind: ImportRecord["kind"],
  resource: unknown,
  id: string = crypto.randomUUID(),
  metadata: Pick<ImportRecord, "representation" | "boundingSphere"> & { visible?: boolean } = {},
) {
  if (imports.some(item => item.id === id)) throw new Error('此工程资料已在场景中，请勿重复加载');
  const item = { id, name, kind, resource, visible: true, adjustable: kind === "Model", ...metadata };
  imports.push(item);
  try {
    if (kind === "3D Tiles") { trackModelQuality(id, name, resource as Cesium3DTileset); videoArFusion.invalidateProjection("model-added-or-restored"); }
    renderLayers();
  } catch (error) {
    const index = imports.indexOf(item); if (index >= 0) imports.splice(index, 1);
    if (kind === '3D Tiles') disposeModelQuality(id, resource as Cesium3DTileset);
    scheduleSceneDisplay(); throw error;
  }
  return id;
}

async function cacheGisBoundingSphere(
  importId: string,
  dataSource: GeoJsonDataSource | KmlDataSource | CzmlDataSource,
) {
  try {
    viewer.scene.requestRender();
    const entities = dataSource.entities.values;
    const display = viewer.dataSourceDisplay as unknown as {
      getBoundingSphere?: (entity: unknown, allowPartial: boolean, result: BoundingSphere) => number;
    };
    if (!display.getBoundingSphere) return;
    const stride = Math.max(1, Math.ceil(entities.length / 1_500));
    const spheres: BoundingSphere[] = [];
    for (let attempt = 0; attempt < 2 && !spheres.length; attempt += 1) {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      for (let index = 0; index < entities.length; index += stride) {
        const result = new BoundingSphere();
        try {
          if (display.getBoundingSphere(entities[index], true, result) === 0) {
            spheres.push(result);
          }
        } catch {
          // Unsupported or time-dynamic entities remain available in the GIS layer.
        }
        if (index > 0 && index % (stride * 300) === 0) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        }
      }
    }
    let cachedSphere = spheres.length ? BoundingSphere.fromBoundingSpheres(spheres) : undefined;
    if (!cachedSphere) {
      const time = viewer.clock.currentTime;
      const positions: Cartesian3[] = [];
      const appendPositions = (values: readonly Cartesian3[] | undefined) => {
        if (!values) return;
        for (const position of values) {
          if (positions.length >= 12_000) return;
          if (position && Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z)) positions.push(position);
        }
      };
      for (let index = 0; index < entities.length && positions.length < 12_000; index += stride) {
        const entity = entities[index];
        const point = entity.position?.getValue(time);
        if (point) appendPositions([point]);
        appendPositions(entity.polyline?.positions?.getValue(time));
        appendPositions(entity.wall?.positions?.getValue(time));
        appendPositions(entity.corridor?.positions?.getValue(time));
        appendPositions(entity.polylineVolume?.positions?.getValue(time));
        const hierarchy = entity.polygon?.hierarchy?.getValue(time);
        if (hierarchy) {
          const pending = [hierarchy];
          while (pending.length && positions.length < 12_000) {
            const current = pending.pop();
            if (!current) continue;
            appendPositions(current.positions);
            pending.push(...current.holes);
          }
        }
        const rectangle = entity.rectangle?.coordinates?.getValue(time);
        if (rectangle) {
          appendPositions([
            Cartesian3.fromRadians(rectangle.west, rectangle.south),
            Cartesian3.fromRadians(rectangle.east, rectangle.south),
            Cartesian3.fromRadians(rectangle.east, rectangle.north),
            Cartesian3.fromRadians(rectangle.west, rectangle.north),
          ]);
        }
      }
      if (positions.length) cachedSphere = BoundingSphere.fromPoints(positions);
    }
    if (!cachedSphere) return;
    const item = imports.find((candidate) => candidate.id === importId && candidate.resource === dataSource);
    if (!item) return;
    item.boundingSphere = cachedSphere;
    scheduleElectronicSandTableRefresh();
  } catch (error) {
    console.warn("[Electronic sand table] GIS range cache skipped", error);
  }
}

const arManagedClippingOwner = {};
sceneEffectsCoordinator.register('managed-clipping', () => getTemporaryWorksClippingManager(viewer).suspend(arManagedClippingOwner));
let markupTools: MarkupTools | null = null;
try {
  markupTools = new MarkupTools(viewer, toast, {
    prepareForDrawing: () => modelEditor.suspendInteractions(),
  });
} catch (error) {
  console.error("[Markup] Module initialization failed without affecting the engineering scene", error);
  const markupTab = document.querySelector<HTMLButtonElement>('.tab[data-tab="markup"]');
  if (markupTab) {
    markupTab.disabled = true;
    markupTab.title = "标绘模块初始化失败，请刷新页面后重试";
  }
  const markupWorkspaceButton = document.querySelector<HTMLButtonElement>("#openMarkupWorkspace");
  if (markupWorkspaceButton) {
    markupWorkspaceButton.disabled = true;
    markupWorkspaceButton.title = "标绘模块初始化失败，请刷新页面后重试";
  }
  const status = document.getElementById("markupStatus");
  if (status) status.textContent = "标绘模块初始化失败；其他现有功能不受影响。";
}
let threeDReport: ThreeDReport | null = null;
try {
  threeDReport = new ThreeDReport(viewer, toast, {
  capture: () => ({
    basemap: $<HTMLSelectElement>("#basemap").value,
    layers: imports.map((item) => ({ id: item.id, name: item.name, kind: item.kind, visible: item.visible })),
  }),
  apply: (snapshot) => {
    let layerListChanged = false;
    for (const saved of snapshot.layers) {
      const item = imports.find((candidate) => candidate.id === saved.id)
        ?? imports.find((candidate) => candidate.name === saved.name && candidate.kind === saved.kind);
      if (!item || item.visible === saved.visible) continue;
      const resource = item.resource as { isDestroyed?: () => boolean };
      if (resource.isDestroyed?.()) continue;
      try {
        setImportVisibility(item, saved.visible, { silent: true, deferRender: true });
        layerListChanged = true;
      } catch (error) {
        console.warn("[3D report] Skipped an unavailable layer while restoring a scene", item.name, error);
      }
    }
    if (layerListChanged) renderLayers();
    if (snapshot.basemap) {
      const select = $<HTMLSelectElement>("#basemap");
      const available = Array.from(select.options).some((option) => option.value === snapshot.basemap);
      const usable = snapshot.basemap !== "local" || localImagery !== null;
      const configured = snapshot.basemap !== "custom" || savedCustomBasemap() !== null;
      if (available && usable && configured && select.value !== snapshot.basemap) {
        select.value = snapshot.basemap;
        setBasemap(snapshot.basemap);
      }
    }
  },
    prepareForPicking: () => modelEditor.select(null),
    beginSession: () => modelEditor.suspendInteractions(),
  });
} catch (error) {
  console.error("[3D report] Module initialization failed without affecting the engineering scene", error);
  const reportTab = document.querySelector<HTMLButtonElement>('.tab[data-tab="report"]');
  if (reportTab) {
    reportTab.disabled = true;
    reportTab.title = "3维汇报模块初始化失败，请刷新页面后重试";
  }
  const status = document.getElementById("reportStatus");
  if (status) {
    status.textContent = "3维汇报模块初始化失败；CAD、倾斜摄影、底图等现有功能不受影响。";
    status.classList.add("error");
  }
}

function visibleImportBounds(modelsOnly = false) {
  const spheres: BoundingSphere[] = [];
  for (const item of imports) {
    if (modelsOnly && item.kind !== 'Model' && item.kind !== '3D Tiles') continue;
    if (!isImportDisplayed(item)) continue;
    const resource = item.resource as { isDestroyed?: () => boolean; boundingSphere?: BoundingSphere };
    try {
      if (resource.isDestroyed?.()) continue;
      const sphere = item.boundingSphere
        ?? (item.kind === "3D Tiles" || item.kind === "Model" ? resource.boundingSphere : undefined);
      if (
        !sphere
        || !Number.isFinite(sphere.center.x)
        || !Number.isFinite(sphere.center.y)
        || !Number.isFinite(sphere.center.z)
        || !Number.isFinite(sphere.radius)
        || sphere.radius < 0
      ) continue;
      spheres.push(sphere);
    } catch {
      // A resource can finish disposal between the visibility check and this read.
    }
  }
  return spheres.length ? BoundingSphere.fromBoundingSpheres(spheres) : undefined;
}

function sandTableProjectArea() {
  const sphere = visibleImportBounds();
  if (!sphere) return undefined;
  const center = Cartographic.fromCartesian(sphere.center);
  if (
    !center
    || !Number.isFinite(center.longitude)
    || !Number.isFinite(center.latitude)
    || !Number.isFinite(sphere.radius)
  ) return undefined;
  const radiusMeters = sphere.radius * 1.2;
  return {
    longitude: CesiumMath.toDegrees(center.longitude),
    latitude: CesiumMath.toDegrees(center.latitude),
    radiusMeters: Math.max(20, radiusMeters),
  };
}

function focusSandTableScene(mode: SandTableFocusMode) {
  if (document.body.classList.contains("report-presentation-mode")) {
    toast("请先退出3维汇报演示，再切换电子沙盘视角", true);
    return;
  }
  if (viewer.scene.mode !== SceneMode.SCENE3D || viewer.scene.morphTime !== 1) {
    toast("电子沙盘快捷视角仅在三维模式可用，请先切换到三维地球", true);
    return;
  }
  viewer.camera.cancelFlight();
  if (mode === "home") {
    viewer.camera.flyTo({
      destination: Cartesian3.fromDegrees(105, 35, 18_000_000),
      orientation: { heading: 0, pitch: -CesiumMath.PI_OVER_TWO, roll: 0 },
      duration: 1.3,
    });
    return;
  }
  const sphere = visibleImportBounds();
  if (!sphere) {
    const fallback = [...imports].reverse().find((item) => isImportDisplayed(item));
    if (fallback) locateImport(fallback);
    else focusSandTableScene("home");
    return;
  }
  if (mode === "fit") {
    viewer.camera.flyToBoundingSphere(sphere, { duration: 1.3 });
    return;
  }
  const centerCartographic = Cartographic.fromCartesian(sphere.center);
  const terrainHeight = centerCartographic ? viewer.scene.globe.getHeight(centerCartographic) : undefined;
  const focusSphere = centerCartographic
    ? new BoundingSphere(
      Cartesian3.fromRadians(
        centerCartographic.longitude,
        centerCartographic.latitude,
        Number.isFinite(terrainHeight) ? terrainHeight as number : 0,
      ),
      sphere.radius,
    )
    : sphere;
  const radius = Math.max(25, sphere.radius);
  const offset = mode === "top"
    ? new HeadingPitchRange(0, -CesiumMath.PI_OVER_TWO + 0.001, radius * 2.35)
    : new HeadingPitchRange(CesiumMath.toRadians(42), CesiumMath.toRadians(-38), radius * 2.75);
  viewer.camera.flyToBoundingSphere(focusSphere, { duration: 1.3, offset });
}

try {
  electronicSandTable = new ElectronicSandTable(viewer, {
    getLayers: () => imports.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      visible: item.visible,
    })),
    setLayerVisibility: (id, visible) => {
      const item = imports.find((candidate) => candidate.id === id);
      if (!item) throw new Error("图层已从当前场景移除");
      const resource = item.resource as { isDestroyed?: () => boolean };
      if (resource.isDestroyed?.()) throw new Error("图层资源已释放");
      if (item.visible !== visible) setImportVisibility(item, visible, { silent: true });
    },
    locateLayer: (id) => {
      const item = imports.find((candidate) => candidate.id === id);
      if (!item) throw new Error("图层已从当前场景移除");
      const resource = item.resource as { isDestroyed?: () => boolean };
      if (resource.isDestroyed?.()) throw new Error("图层资源已释放");
      if (!item.visible) setImportVisibility(item, true, { silent: true });
      locateImport(item);
    },
    focusScene: focusSandTableScene,
  });
} catch (error) {
  console.error("[Electronic sand table] Module initialization failed without affecting the scene", error);
  const tab = document.querySelector<HTMLButtonElement>('.tab[data-tab="sandtable"]');
  if (tab) {
    tab.disabled = true;
    tab.title = "电子沙盘初始化失败，请刷新页面后重试";
  }
  const status = document.getElementById("sandTableStatus");
  if (status) status.textContent = "电子沙盘初始化失败；其他现有功能不受影响。";
}

temporaryWorks = new TemporaryWorksPanel({
  root: $('[data-panel="temporary-works"]'),
  viewer,
  store: temporaryWorksStore,
  getTilesets: () => imports.flatMap(item => {
    if (item.kind !== "3D Tiles" || !isImportDisplayed(item)) return [];
    const tileset = item.resource as Cesium3DTileset;
    return !tileset.isDestroyed() && tileset.show ? [{ id: item.id, name: item.name, tileset }] : [];
  }),
  canEdit: () => Boolean(managementWorkspace?.getWorkbenchSceneContext().canEdit
    && managementWorkspace.getWorkbenchLayerAccess().files),
  beginInteractionSession: () => {
    const drawing = document.querySelector<HTMLButtonElement>("#markupCancelDrawing");
    if (drawing && !drawing.disabled) throw new Error("请先完成或取消当前标绘，再拾取临建规划基准点");
    viewer.camera.cancelFlight();
    const restores: Array<() => void> = [];
    const restore = () => { for (const resume of restores.splice(0).reverse()) resume(); };
    try {
      restores.push(modelEditor.suspendInteractions());
    } catch (error) { restore(); throw error; }
    return restore;
  },
  onPlansChanged: scheduleSceneDisplay,
  onVisibilityChange: (id, visible) => sceneDisplayPanel?.setVisibility([`temporary-works:${id}`], visible),
  onRequestRemove: async id => {
    if (!sceneDisplayPanel) { await temporaryWorks?.removePlan(id); return; }
    syncSceneDisplay();
    await sceneDisplayPanel.removeItem(`temporary-works:${id}`);
  },
  onRequestClose: () => { document.querySelector<HTMLButtonElement>('.tab[data-tab="tiles"]')?.click(); },
  toast,
});
onPageDispose(() => temporaryWorks?.destroy());

try {
  undergroundPipelines = new UndergroundPipelinesController({
    viewer, root: $('[data-panel="underground-pipelines"]'),
    getContext: () => {
      const state = managementWorkspace?.getWorkbenchSceneContext(), access = managementWorkspace?.getWorkbenchLayerAccess();
      return state?.canView && access?.models && access.files && state.projectId && state.actorId
        ? { projectId: state.projectId, actorId: state.actorId, canEdit: state.canEdit } : null;
    },
    getPhotographies: () => imports.flatMap(item => item.kind === '3D Tiles' && isImportAllowed(item)
      && !(item.resource as Cesium3DTileset).isDestroyed() ? [{ id: item.id, name: item.name, tileset: item.resource as Cesium3DTileset }] : []),
    getModels: () => {
      const records = [...(projectLibrary?.records.values() ?? [])].filter(record => record.kind === 'Model' && isLibraryRecordAllowed(record));
      return records.map(record => ({ id: record.id, name: record.name,
        model: imports.find(item => item.id === record.id && item.kind === 'Model' && isImportAllowed(item))?.resource as Model | undefined,
        version: JSON.stringify([record.files.data?.url, record.files.source?.url, record.updatedAt]) }));
    },
    beginInteractionSession: () => {
      if (modelLoadBusy || modelPlacementPending || modelPlacementSaving || modelEditor.isEditing || photogrammetryEditor?.isOpen
        || engineeringComponents?.isPicking || document.body.classList.contains('workbench-machinery-open') || videoModelOverlay?.active)
        throw new Error('请先完成模型、摄影或机械的当前编辑，再拾取管线参考点。');
      if (markupTools?.hasActiveInteraction) throw new Error('请先完成或取消当前标绘，再拾取管线参考点。');
      if (temporaryWorks?.close() === false) throw new Error('请先保存或取消临建草稿。');
      viewer.camera.cancelFlight(); surfaceEdits?.close(); engineeringComponents?.close();
      const restores: Array<() => void> = [], restore = () => { for (const resume of restores.splice(0).reverse()) resume(); };
      try { restores.push(modelEditor.suspendInteractions()); const markup = markupTools?.suspendInteractions(); if (markup) restores.push(markup); }
      catch (error) { restore(); throw error; }
      return restore;
    },
    onChanged: scheduleSceneDisplay,
    onVisibilityChange: (id, visible) => sceneDisplayPanel?.setVisibility([`pipeline:${id}`], visible),
    onRequestEdit: id => { if (openExistingEditor('underground-pipelines')) undergroundPipelines?.editPlan(id); },
    toast,
  });
  const controller = undergroundPipelines;
  let unregister: () => void;
  try { unregister = sceneEffectsCoordinator.register('underground-pipelines', () => controller.suspendExternalSceneEffects()); }
  catch (error) { controller.destroy(); undergroundPipelines = undefined; throw error; }
  onPageDispose(() => { try { controller.destroy(); } finally { unregister(); } });
} catch (error) {
  console.error('[Underground pipelines] Initialization failed without changing existing modules', error);
  document.querySelector<HTMLButtonElement>('[data-tab="underground-pipelines"]')!.disabled = true;
}

try {
  gaussianSplats = new GaussianSplatsController({
    viewer,
    deferRestore: true,
    root: $('[data-panel="gaussian-splats"]'),
    getContext: () => managementWorkspace?.getGaussianSplatContext() ?? null,
    getOverrides: () => {
      syncSceneDisplay();
      return sceneDisplayPanel?.getOverrides() ?? {};
    },
    prepareRemoval: id => sceneDisplayPanel?.prepareItemDeletion(`gaussian-splat:${id}`),
    reserveCamera: reserveImportCamera,
    beginInteractionSession: () => {
      if (modelLoadBusy || modelPlacementPending || modelPlacementSaving || modelEditor.isEditing || photogrammetryEditor?.isOpen
        || engineeringComponents?.isPicking || document.body.classList.contains('workbench-machinery-open') || videoModelOverlay?.active)
        throw new Error('请先完成模型、摄影或机械的当前编辑，再在场景中点选高斯泼溅位置。');
      if (markupTools?.hasActiveInteraction) throw new Error('请先完成或取消当前标绘，再点选高斯泼溅位置。');
      if (temporaryWorks?.close() === false) throw new Error('请先保存或取消临建草稿。');
      viewer.camera.cancelFlight(); surfaceEdits?.close(); engineeringComponents?.close();
      const restores: Array<() => void> = [], restore = () => { for (const resume of restores.splice(0).reverse()) resume(); };
      try { restores.push(modelEditor.suspendInteractions()); const markup = markupTools?.suspendInteractions(); if (markup) restores.push(markup); }
      catch (error) { restore(); throw error; }
      return restore;
    },
    acquirePoseEditor: () => {
      if (modelLoadBusy || modelPlacementPending || modelPlacementSaving || photogrammetryEditor?.busy) {
        throw new Error('请先完成当前模型或倾斜摄影操作。');
      }
      if (temporaryWorks?.close() === false) throw new Error('请先保存或取消临建草稿。');
      if (photogrammetryEditor && !photogrammetryEditor.cancel()) throw new Error('倾斜摄影位置正在保存，请稍候。');
      surfaceEdits?.close(); engineeringComponents?.close(); modelEditor.endEditing(); modelAppearancePanel.close();
      videoModelOverlay?.setPanelActive(false); videoArFusion.setPanelActive(false);
      const restores: Array<() => void> = [];
      const release = () => { for (const restore of restores.splice(0).reverse()) { try { restore(); } catch (error) { console.warn('[Gaussian splat editor] Restore failed', error); } } };
      try {
        restores.push(sceneEffectsCoordinator.acquire());
        restores.push(modelEditor.suspendInteractions());
        const markup = markupTools?.suspendInteractions(); if (markup) restores.push(markup);
        return release;
      } catch (error) { release(); throw error; }
    },
    onChanged: scheduleSceneDisplay,
    onVisibilityChange: (id, visible) => sceneDisplayPanel?.setVisibility([`gaussian-splat:${id}`], visible),
    toast,
  });
  const splatsController = gaussianSplats;
  onPageDispose(() => splatsController.destroy());
} catch (error) {
  console.error('[Gaussian splats] Initialization failed without changing existing modules', error);
  const tab = document.querySelector<HTMLButtonElement>('[data-tab="gaussian-splats"]');
  if (tab) tab.disabled = true;
}

try {
  surfaceEdits = new SurfaceEditController({
    viewer, root: $("#surfaceEditPanel"),
    getContext: () => {
      const state = managementWorkspace?.getWorkbenchSceneContext();
      return state?.canView && managementWorkspace?.getWorkbenchLayerAccess().files && state.projectId
        ? JSON.stringify([state.projectId, state.actorId ?? null]) : null;
    },
    getTargets: () => imports.flatMap(item => {
      if (item.kind !== "3D Tiles" || !isImportDisplayed(item)) return [];
      const tileset = item.resource as Cesium3DTileset;
      return !tileset.isDestroyed() && tileset.show ? [{ id: item.id, name: item.name, tileset }] : [];
    }),
    canEdit: () => Boolean(managementWorkspace?.getWorkbenchSceneContext().canEdit && managementWorkspace.getWorkbenchLayerAccess().files),
    beginInteractionSession: () => {
      if (document.body.classList.contains('workbench-machinery-open')) throw new Error('请先完成或关闭施工机械编辑，再绘制地表范围。');
      const drawing = document.querySelector<HTMLButtonElement>("#markupCancelDrawing");
      if (drawing && !drawing.disabled) throw new Error("请先完成或取消当前标绘，再绘制地表编辑范围。");
      viewer.camera.cancelFlight(); temporaryWorks?.close();
      const restores: Array<() => void> = [];
      const restore = () => {
        for (const resume of restores.splice(0).reverse()) {
          try { resume(); } catch (error) { console.warn('[Surface edit] Unable to restore an interaction owner', error); }
        }
      };
      try {
        restores.push(modelEditor.suspendInteractions());
        const markup = markupTools?.suspendInteractions(); if (markup) restores.push(markup);
      } catch (error) { restore(); throw error; }
      return restore;
    },
    onChanged: scheduleSceneDisplay,
    onVisibilityChange: (id, visible) => sceneDisplayPanel?.setVisibility([`surface-edit:${id}`], visible),
    toast,
  });
  const controller = surfaceEdits;
  let unregisterEffects: () => void;
  try { unregisterEffects = sceneEffectsCoordinator.register('surface-edit', () => controller.suspendExternalSceneEffects()); }
  catch (error) { controller.destroy(); surfaceEdits = undefined; throw error; }
  const entry = document.createElement('button'); entry.type = 'button'; entry.id = 'openSurfaceEdit'; entry.textContent = '地表编辑';
  entry.title = '地表开挖、土体补面与局部压平';
  document.querySelector('.map-controls')?.insertBefore(entry, $("#configureBasemap"));
  entry.addEventListener('click', () => {
    if (!finishPhotogrammetryPreview()) return;
    videoModelOverlay?.setPanelActive(false); videoArFusion.setPanelActive(false);
    surfaceEdits?.open();
  });
  document.querySelector('.tabs')?.addEventListener('click', () => surfaceEdits?.close());
  onPageDispose(() => { try { controller.destroy(); } finally { unregisterEffects(); entry.remove(); } });
} catch (error) { console.error('[Surface edit] Initialization failed without modifying the existing scene', error); }

try {
  modelContactOcclusion = new ModelContactOcclusionController({
    effect: 'projection',
    viewer,
    getContext: () => {
      const state = managementWorkspace?.getWorkbenchSceneContext();
      return state?.canView && state.projectId && managementWorkspace?.getWorkbenchLayerAccess().models
        ? { projectId: state.projectId, actorId: state.actorId } : null;
    },
    getInstances: () => imports.flatMap(item => {
      if (item.kind !== 'Model' || !isImportAllowed(item)) return [];
      const model = item.resource as Model, record = projectLibrary?.records.get(item.id);
      const url = record?.files.data?.url ?? record?.files.source?.url;
      return url && !model.isDestroyed() ? [{ id: item.id, name: item.name, model, url }] : [];
    }),
    getTargets: () => imports.flatMap(item => item.kind === '3D Tiles' && isImportAllowed(item)
      && !(item.resource as Cesium3DTileset).isDestroyed() ? [{ id: item.id, name: item.name, tileset: item.resource as Cesium3DTileset }] : []),
    onChanged: () => {
      // Status updates schedule the directory only; they never recursively run model synchronization.
      if (!sceneDisplayReady || sceneDisplayFrame) return;
      sceneDisplayFrame = requestAnimationFrame(() => { sceneDisplayFrame = 0; if (sceneDisplayReady) syncSceneDisplay(); });
    },
    toast,
  });
  const contact = modelContactOcclusion;
  let unregisterContact: () => void;
  try { unregisterContact = sceneEffectsCoordinator.register('model-contact', () => contact.suspendExternalSceneEffects()); }
  catch (error) { contact.dispose(); modelContactOcclusion = undefined; throw error; }
  onPageDispose(() => { unregisterContact(); contact.dispose(); });
  engineeringComponents = new EngineeringComponentsController({
    viewer,
    modelContact: contact,
    getContext: () => {
      const state = managementWorkspace?.getWorkbenchSceneContext();
      return state?.canView && state.projectId && managementWorkspace?.getWorkbenchLayerAccess().models
        ? { projectId: state.projectId, actorId: state.actorId } : null;
    },
    getInstances: () => imports.flatMap(item => {
      if (item.kind !== 'Model' || !isImportAllowed(item)) return [];
      const model = item.resource as Model, record = projectLibrary?.records.get(item.id);
      const url = record?.files.data?.url ?? record?.files.source?.url;
      return url && !model.isDestroyed() ? [{ id: item.id, name: item.name, model, url, visible: isImportDisplayed(item) }] : [];
    }),
    getPhotographyTargets: () => {
      if (!managementWorkspace?.getWorkbenchLayerAccess().files) return [];
      return imports.flatMap(item => {
        if (item.kind !== '3D Tiles' || !isImportAllowed(item)) return [];
        const tileset = item.resource as Cesium3DTileset;
        return !tileset.isDestroyed() ? [{ id: item.id, name: item.name, tileset }] : [];
      });
    },
    canPick: () => !modelPlacementPending && !modelLoadBusy && !videoModelOverlay?.active && !photogrammetryEditor?.isOpen
      && !document.body.classList.contains('workbench-machinery-open') && !markupTools?.hasActiveInteraction,
    beginInteractionSession: () => {
      const restores: Array<() => void> = [];
      const restore = () => { for (const release of restores.splice(0).reverse()) { try { release(); } catch (error) { console.warn('[Engineering components] Interaction restore failed', error); } } };
      try { restores.push(modelEditor.suspendInteractions()); const release = markupTools?.suspendInteractions(); if (release) restores.push(release); }
      catch (error) { restore(); throw error; }
      return restore;
    },
    toast,
  });
  const controller = engineeringComponents;
  let unregister: () => void;
  try { unregister = sceneEffectsCoordinator.register('engineering-components', () => controller.suspendExternalSceneEffects()); }
  catch (error) { controller.dispose(); engineeringComponents = undefined; throw error; }
  const entry = document.createElement('button'); entry.type = 'button'; entry.id = 'openEngineeringComponents'; entry.textContent = '工程构件';
  document.querySelector('.map-controls')?.insertBefore(entry, $('#configureBasemap'));
  entry.addEventListener('click', () => {
    void ensureManagementWorkspace().then(() => {
      if (!finishPhotogrammetryPreview()) return;
      surfaceEdits?.close(); controller.open();
    }).catch(error => toast(error instanceof Error ? error.message : String(error), true));
  });
  document.querySelector('.tabs')?.addEventListener('click', () => controller.close());
  document.getElementById('openSurfaceEdit')?.addEventListener('click', () => controller.close());
  onPageDispose(() => { unregister(); controller.dispose(); entry.remove(); });
  if (import.meta.env.DEV) Object.assign(window, { __engineeringComponents: controller, __modelContactOcclusion: contact });
} catch (error) { console.error('[Engineering components] Initialization failed without modifying the existing scene', error); }

try {
  sandTableFacilities = new SandTableFacilities(viewer, {
    projectId: "current-digital-twin-project",
    beginInteractionSession: () => {
      const resumes: Array<() => void> = [];
      let restored = false;
      const restoreAll = () => {
        if (restored) return;
        restored = true;
        for (let index = resumes.length - 1; index >= 0; index -= 1) {
          try { resumes[index](); }
          catch (error) { console.warn("[Sand facilities] Unable to restore an interaction owner", error); }
        }
      };
      try {
        resumes.push(modelEditor.suspendInteractions());
        const resumeMarkup = markupTools?.suspendInteractions();
        if (resumeMarkup) resumes.push(resumeMarkup);
      } catch (error) {
        restoreAll();
        throw error;
      }
      return restoreAll;
    },
    stopCameraMotion: () => {
      electronicSandTable?.stopTour();
      try { viewer.camera.cancelFlight(); } catch { /* No active camera flight. */ }
    },
    toast,
  });
} catch (error) {
  console.error("[Sand facilities] Module initialization failed without affecting the scene", error);
  const status = document.getElementById("sandFacilityStatus");
  if (status) {
    status.textContent = "施工场布初始化失败；电子沙盘和其他模块仍可继续使用。";
    status.classList.add("error");
  }
}

try {
  sandTableProjectControl = new SandTableProjectControl({
    getLayers: () => imports.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      visible: item.visible,
    })),
    locateLayer: (id) => {
      const item = imports.find((candidate) => candidate.id === id);
      if (!item) throw new Error("关联图层已从当前场景移除");
      const resource = item.resource as { isDestroyed?: () => boolean };
      if (resource.isDestroyed?.()) throw new Error("关联图层资源已释放");
      if (!item.visible) setImportVisibility(item, true, { silent: true });
      locateImport(item);
    },
  });
} catch (error) {
  console.error("[Sand table project control] Module initialization failed without affecting the scene", error);
  const status = document.getElementById("sandProjectControlStatus");
  if (status) {
    status.textContent = "项目管控初始化失败；电子沙盘和其他现有功能不受影响。";
    status.classList.add("error");
  }
}

const DIGITAL_TWIN_PROJECT_ID = "current-project";
const DIGITAL_TWIN_BASEMAP_ID = "platform:basemap";
const digitalTwinDataCenter = new DigitalTwinDataCenter();
const digitalTwinUnsubscribers: Array<() => void> = [];
let digitalTwinOverview: DigitalTwinOverview;
let digitalTwinSyncTimer = 0;

const DIGITAL_TWIN_RESOURCE_LABELS: Readonly<Record<DigitalTwinDataResource["type"], string>> = {
  CAD: "CAD 图纸",
  "3D Tiles": "倾斜摄影",
  GIS: "GIS 数据",
  Model: "工程模型",
  "Drone Video": "历史视频记录",
  Imagery: "底图影像",
  Document: "工程文档",
  Other: "其他数据",
};

const DIGITAL_TWIN_MARKUP_LABELS: Readonly<Record<string, string>> = {
  point: "点标绘",
  text: "文字标绘",
  label: "标签",
  polyline: "线标绘",
  polygon: "面标绘",
  rectangle: "矩形标绘",
  circle: "圆形标绘",
  facade: "立面标绘",
  volume: "体标绘",
};

function activeBasemapName() {
  const select = $<HTMLSelectElement>("#basemap");
  return select.selectedOptions[0]?.textContent?.trim() || (activeBasemapKey === "none" ? "无底图" : "当前底图");
}

function initializeDigitalTwinProject(): DigitalTwinProject {
  const restored = digitalTwinDataCenter.getProject(DIGITAL_TWIN_PROJECT_ID);
  if (restored) return restored;
  return digitalTwinDataCenter.upsertProject({
    id: DIGITAL_TWIN_PROJECT_ID,
    name: "当前工程数字孪生项目",
    type: "infrastructure",
    status: "active",
    description: "统一管理当前工作区中的工程图层、标绘、监测、档案和3维汇报元数据。",
    tags: ["数字孪生", "工程项目"],
  });
}

function fillDigitalTwinProjectForm(project: DigitalTwinProject) {
  $<HTMLInputElement>("#digitalTwinProjectName").value = project.name;
  $<HTMLSelectElement>("#digitalTwinProjectType").value = project.type;
  $<HTMLSelectElement>("#digitalTwinProjectStatus").value = project.status;
  $<HTMLInputElement>("#digitalTwinProjectOwner").value = project.owner;
  $<HTMLInputElement>("#digitalTwinProjectLocation").value = typeof project.metadata.location === "string" ? project.metadata.location : "";
  $<HTMLTextAreaElement>("#digitalTwinProjectDescription").value = project.description;
}

function digitalTwinResourceInputs(): DataResourceInput[] {
  const resources = imports.map((item) => dataResourceFromImport(item, DIGITAL_TWIN_PROJECT_ID));
  const basemapVisible = activeBasemapKey !== "none";
  resources.push({
    id: DIGITAL_TWIN_BASEMAP_ID,
    name: activeBasemapName(),
    type: "Imagery",
    status: basemapVisible ? "ready" : "hidden",
    visible: basemapVisible,
    projectId: DIGITAL_TWIN_PROJECT_ID,
    description: basemapVisible ? "当前数字地球底图" : "当前已关闭底图显示",
    tags: ["底图", activeBasemapKey || "street"],
    metadata: {
      sourceType: activeBasemapKey || "street",
      localFile: activeBasemapKey === "local",
    },
  });
  return resources;
}

function digitalTwinBusinessInputs(): BusinessRecordInput[] {
  const records: BusinessRecordInput[] = [];
  const markupSnapshot = markupTools?.getOverviewSnapshot();
  for (const item of markupSnapshot?.items ?? []) {
    records.push({
      id: `markup:${item.id}`,
      name: item.name,
      type: "other",
      status: "open",
      projectId: DIGITAL_TWIN_PROJECT_ID,
      recordedAt: item.updatedAt,
      updatedAt: item.updatedAt,
      tags: ["标绘", DIGITAL_TWIN_MARKUP_LABELS[item.kind] ?? item.kind],
      metadata: { module: "markup", kind: item.kind, visible: item.visible },
    });
  }

  const reportSnapshot = threeDReport?.getOverviewSnapshot();
  for (const page of reportSnapshot?.pages ?? []) {
    records.push({
      id: `report:${page.id}`,
      name: page.title || `第 ${page.index} 页`,
      type: "report",
      status: page.hasScene ? "in-progress" : "open",
      projectId: DIGITAL_TWIN_PROJECT_ID,
      tags: ["3维汇报", page.hasScene ? "已绑定场景" : "未绑定场景"],
      metadata: {
        module: "threeDReport",
        pageIndex: page.index,
        hasScene: page.hasScene,
        annotationCount: page.annotationCount,
      },
    });
  }

  const sandTableSnapshot = electronicSandTable?.getOverviewSnapshot();
  for (const viewpoint of sandTableSnapshot?.viewpoints ?? []) {
    records.push({
      id: `sandtable:${viewpoint.id}`,
      name: viewpoint.name,
      type: "other",
      status: "open",
      projectId: DIGITAL_TWIN_PROJECT_ID,
      recordedAt: viewpoint.createdAt,
      createdAt: viewpoint.createdAt,
      updatedAt: viewpoint.createdAt,
      tags: ["电子沙盘", "收藏视点"],
      metadata: {
        module: "electronicSandTable",
        tourState: sandTableSnapshot?.tourState ?? "stopped",
      },
    });
  }

  const projectControlSnapshot = sandTableProjectControl?.getOverviewSnapshot();
  const today = currentLocalDateKey();
  for (const task of projectControlSnapshot?.tasks ?? []) {
    const delayed = task.status !== "completed" && task.progress < 100 && task.planEnd < today;
    records.push({
      id: `progress:${task.id}`,
      name: task.name,
      type: "other",
      status: task.status === "completed" ? "closed" : task.status === "in-progress" ? "in-progress" : "open",
      projectId: DIGITAL_TWIN_PROJECT_ID,
      ...(task.layerId ? { resourceId: task.layerId } : {}),
      recordedAt: task.updatedAt,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      description: task.notes,
      tags: ["电子沙盘", "项目进度", delayed ? "已延期" : task.status],
      metadata: {
        module: "sandTableProjectControl",
        recordKind: "progress",
        progress: task.progress,
        weight: task.weight,
        planStart: task.planStart,
        planEnd: task.planEnd,
        taskStatus: task.status,
        owner: task.owner,
        layerId: task.layerId,
        delayed,
      },
    });
  }
  for (const risk of projectControlSnapshot?.risks ?? []) {
    const active = risk.status === "open" || risk.status === "handling";
    const overdue = active && risk.dueDate < today;
    records.push({
      id: `risk:${risk.id}`,
      name: risk.name,
      type: "issue",
      status: risk.status === "handling" ? "in-progress" : risk.status,
      projectId: DIGITAL_TWIN_PROJECT_ID,
      ...(risk.layerId ? { resourceId: risk.layerId } : {}),
      recordedAt: risk.updatedAt,
      createdAt: risk.createdAt,
      updatedAt: risk.updatedAt,
      description: risk.description,
      tags: ["电子沙盘", "风险管控", risk.category, risk.level],
      metadata: {
        module: "sandTableProjectControl",
        recordKind: "risk",
        riskLevel: risk.level,
        riskStatus: risk.status,
        category: risk.category,
        owner: risk.owner,
        dueDate: risk.dueDate,
        layerId: risk.layerId,
        overdue,
        active,
        hasMeasure: Boolean(risk.measure),
      },
    });
  }
  return records;
}

function metadataNumber(record: DigitalTwinBusinessRecord, key: string) {
  const value = record.metadata[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function metadataBoolean(record: DigitalTwinBusinessRecord, key: string, fallback = true) {
  const value = record.metadata[key];
  return typeof value === "boolean" ? value : fallback;
}

function currentLocalDateKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function dataResourceOverviewRecord(resource: DigitalTwinDataResource): DigitalTwinResourceRecord {
  const type = resource.type === "3D Tiles" ? "tiles" : resource.type.toLocaleLowerCase();
  return {
    id: `catalog:resource:${resource.id}`,
    name: resource.name,
    type,
    typeLabel: DIGITAL_TWIN_RESOURCE_LABELS[resource.type],
    health: resource.status === "error" ? "alarm" : resource.status === "loading" ? "warning" : resource.status === "archived" ? "offline" : "healthy",
    description: resource.description || (resource.visible ? "已接入当前三维场景" : "当前已隐藏"),
    source: resource.id === DIGITAL_TWIN_BASEMAP_ID ? "数字地球底图" : "工程图层目录",
    updatedAt: resource.updatedAt,
    visible: resource.visible,
    tags: resource.tags,
  };
}

function businessOverviewRecord(record: DigitalTwinBusinessRecord): DigitalTwinResourceRecord {
  if (record.id.startsWith("markup:")) {
    const kind = typeof record.metadata.kind === "string" ? record.metadata.kind : "other";
    return {
      id: `catalog:business:${record.id}`,
      name: record.name,
      type: "markup",
      typeLabel: DIGITAL_TWIN_MARKUP_LABELS[kind] ?? "标绘对象",
      health: "healthy",
      description: "场景空间标绘",
      source: "标绘模块",
      updatedAt: record.updatedAt,
      visible: metadataBoolean(record, "visible"),
      tags: record.tags,
    };
  }
  if (record.id.startsWith("progress:")) {
    const progress = metadataNumber(record, "progress");
    const delayed = metadataBoolean(record, "delayed", false);
    const owner = typeof record.metadata.owner === "string" && record.metadata.owner ? record.metadata.owner : "未指定责任人";
    const planEnd = typeof record.metadata.planEnd === "string" ? record.metadata.planEnd : "-";
    const taskStatus = typeof record.metadata.taskStatus === "string" ? record.metadata.taskStatus : "not-started";
    return {
      id: `catalog:business:${record.id}`,
      name: record.name,
      type: "progress",
      typeLabel: "项目进度",
      health: delayed ? "alarm" : taskStatus === "paused" ? "warning" : "healthy",
      description: `完成 ${progress}% · 计划完成 ${planEnd} · ${owner}`,
      source: "电子沙盘·项目进度",
      updatedAt: record.updatedAt,
      tags: record.tags,
    };
  }
  if (record.id.startsWith("risk:")) {
    const active = metadataBoolean(record, "active", false);
    const overdue = metadataBoolean(record, "overdue", false);
    const riskLevel = typeof record.metadata.riskLevel === "string" ? record.metadata.riskLevel : "medium";
    const category = typeof record.metadata.category === "string" ? record.metadata.category : "其他";
    const dueDate = typeof record.metadata.dueDate === "string" ? record.metadata.dueDate : "-";
    const health = !active ? "healthy" : riskLevel === "critical" || overdue ? "alarm" : "warning";
    return {
      id: `catalog:business:${record.id}`,
      name: record.name,
      type: "risk",
      typeLabel: "风险管控",
      health,
      description: `${category} · ${riskLevel === "critical" ? "重大" : riskLevel === "high" ? "高" : riskLevel === "medium" ? "一般" : "低"}风险 · 整改期限 ${dueDate}${overdue ? " · 已逾期" : ""}`,
      source: "电子沙盘·风险管控",
      updatedAt: record.updatedAt,
      tags: record.tags,
    };
  }
  if (record.id.startsWith("sandtable:")) {
    return {
      id: `catalog:business:${record.id}`,
      name: record.name,
      type: "sandtable",
      typeLabel: "电子沙盘视点",
      health: "healthy",
      description: "已收藏的工程展示视角，可直接定位或加入自动巡游",
      source: "电子沙盘模块",
      updatedAt: record.updatedAt,
      tags: record.tags,
    };
  }
  const pageIndex = metadataNumber(record, "pageIndex");
  return {
    id: `catalog:business:${record.id}`,
    name: record.name,
    type: record.id.startsWith("report:") ? "report" : "other",
    typeLabel: record.id.startsWith("report:") ? "3维汇报页" : "业务记录",
    health: record.status === "archived" ? "offline" : "healthy",
    description: record.id.startsWith("report:")
      ? `第 ${pageIndex || "-"} 页 · ${metadataBoolean(record, "hasScene", false) ? "已绑定三维场景" : "尚未绑定场景"} · ${metadataNumber(record, "annotationCount")} 个空间标注`
      : record.description,
    source: record.id.startsWith("report:") ? "3维汇报模块" : "统一数据中心",
    updatedAt: record.updatedAt,
    tags: record.tags,
  };
}

function buildDigitalTwinOverviewSnapshot(): DigitalTwinOverviewSnapshot {
  const project = digitalTwinDataCenter.getProject(DIGITAL_TWIN_PROJECT_ID);
  const resources = digitalTwinDataCenter
    .queryResources({ projectId: DIGITAL_TWIN_PROJECT_ID })
    .filter((resource) => resource.type !== "Drone Video")
    .map(dataResourceOverviewRecord);
  const businessRecords = digitalTwinDataCenter.queryBusinessRecords({ projectId: DIGITAL_TWIN_PROJECT_ID }).map(businessOverviewRecord);
  const projectControlSnapshot = sandTableProjectControl?.getOverviewSnapshot();
  const activeControlRisks = projectControlSnapshot?.risks.filter((risk) => risk.status === "open" || risk.status === "handling") ?? [];
  const today = currentLocalDateKey();
  const controlRiskAlarms = activeControlRisks.filter((risk) => risk.level === "critical" || risk.dueDate < today).length;
  const controlRiskWarnings = activeControlRisks.length - controlRiskAlarms;
  const delayedTasks = projectControlSnapshot?.delayedTasks ?? 0;
  const criticalAlerts = controlRiskAlarms + delayedTasks;
  const warningAlerts = controlRiskWarnings;
  const activeAlerts = criticalAlerts + warningAlerts;
  return {
    projectName: project?.name || "当前工程数字孪生项目",
    generatedAt: new Date().toISOString(),
    resources: [...resources, ...businessRecords],
    alerts: {
      active: activeAlerts,
      critical: criticalAlerts,
      warning: warningAlerts,
      message: activeAlerts
        ? `延期任务 ${delayedTasks} 项、活动风险 ${activeControlRisks.length} 项需要关注。`
        : "当前没有活动预警。",
    },
  };
}

function updateDigitalTwinSidebar() {
  const markupSnapshot = markupTools?.getOverviewSnapshot();
  const projectControlSnapshot = sandTableProjectControl?.getOverviewSnapshot();
  $("#digitalTwinLayerCount").textContent = String(imports.length);
  $("#digitalTwinVisibleCount").textContent = String(imports.filter((item) => item.visible).length);
  $("#digitalTwinMarkupCount").textContent = String(markupSnapshot?.total ?? 0);
  $("#digitalTwinAlertCount").textContent = String(
    (projectControlSnapshot?.delayedTasks ?? 0) + (projectControlSnapshot?.activeRisks ?? 0),
  );
  const persistence = digitalTwinDataCenter.getPersistenceStatus();
  $("#digitalTwinStorageStatus").textContent = persistence.lastWriteSucceeded
    ? "目录元数据已安全保存到本机浏览器；模型、视频和照片不会重复写入目录。"
    : "目录在当前会话中正常可用；本机元数据持久化暂不可用，模型、视频和照片不受影响。";
}

function syncDigitalTwinDataCenter() {
  if (!digitalTwinSyncReady) return;
  window.clearTimeout(digitalTwinSyncTimer);
  digitalTwinSyncTimer = 0;
  try {
    digitalTwinDataCenter.reconcile({
      resources: digitalTwinResourceInputs(),
      businessRecords: digitalTwinBusinessInputs(),
    });
    updateDigitalTwinSidebar();
    digitalTwinOverview.setSnapshot(buildDigitalTwinOverviewSnapshot());
  } catch (error) {
    console.warn("[Digital twin data center] Synchronization skipped without affecting the scene", error);
    $("#digitalTwinStorageStatus").textContent = "数据目录本次同步失败；当前三维场景和原业务数据不受影响。";
  }
}

function scheduleDigitalTwinSync() {
  if (!digitalTwinSyncReady) return;
  window.clearTimeout(digitalTwinSyncTimer);
  digitalTwinSyncTimer = window.setTimeout(syncDigitalTwinDataCenter, 180);
}

function activateDigitalTwinModule(tabName: "markup" | "report") {
  const tab = document.querySelector<HTMLButtonElement>(`.tab[data-tab="${tabName}"]`);
  if (!tab || tab.disabled) return false;
  tab.click();
  return true;
}

function selectDigitalTwinOverviewResource(resource: DigitalTwinResourceRecord) {
  digitalTwinOverview.close();
  if (resource.id.startsWith("catalog:resource:")) {
    const resourceId = resource.id.slice("catalog:resource:".length);
    if (resourceId === DIGITAL_TWIN_BASEMAP_ID) {
      $<HTMLSelectElement>("#basemap").focus();
      toast(`当前底图：${activeBasemapName()}`);
      return;
    }
    const item = imports.find((candidate) => candidate.id === resourceId);
    if (!item) return toast("该图层已从场景移除，数据目录即将刷新", true);
    try {
      if (!item.visible) setImportVisibility(item, true, { silent: true });
      locateImport(item);
      toast(`已定位：${item.name}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : "图层定位失败", true);
    }
    return;
  }
  if (!resource.id.startsWith("catalog:business:")) return;
  const recordId = resource.id.slice("catalog:business:".length);
  if (recordId.startsWith("markup:")) activateDigitalTwinModule("markup");
  else if (recordId.startsWith("report:")) activateDigitalTwinModule("report");
  else if (recordId.startsWith("sandtable:")) {
    const tab = document.querySelector<HTMLButtonElement>('.tab[data-tab="sandtable"]');
    tab?.click();
    electronicSandTable?.locateViewpoint(recordId.slice("sandtable:".length));
  }
  else if (recordId.startsWith("progress:")) {
    document.querySelector<HTMLButtonElement>('.tab[data-tab="sandtable"]')?.click();
    sandTableProjectControl?.locateTask(recordId.slice("progress:".length));
  }
  else if (recordId.startsWith("risk:")) {
    document.querySelector<HTMLButtonElement>('.tab[data-tab="sandtable"]')?.click();
    sandTableProjectControl?.locateRisk(recordId.slice("risk:".length));
  }

}

fillDigitalTwinProjectForm(initializeDigitalTwinProject());
digitalTwinOverview = new DigitalTwinOverview($("#digitalTwinOverviewHost"), {
  title: "数字孪生项目总览",
  initiallyOpen: false,
  onResourceSelect: selectDigitalTwinOverviewResource,
});

try {
  sandTablePresentation = new ElectronicSandTablePresentation(viewer, {
    getProjectArea: sandTableProjectArea,
    getMetrics: () => {
      const projectControl = sandTableProjectControl?.getOverviewSnapshot();
      return {
        projectName: digitalTwinDataCenter.getProject(DIGITAL_TWIN_PROJECT_ID)?.name || "当前工程数字孪生项目",
        totalLayers: imports.length,
        visibleLayers: imports.filter((item) => item.visible).length,
        overallProgress: projectControl?.overallProgress ?? 0,
        activeRisks: projectControl?.activeRisks ?? 0,
        delayedTasks: projectControl?.delayedTasks ?? 0,
      };
    },
    focusProject: () => focusSandTableScene("fit"),
    getContourTilesets: () => imports.flatMap((item) => {
      if (item.kind !== "3D Tiles") return [];
      const tileset = item.resource as Cesium3DTileset;
      try {
        if (tileset.isDestroyed()) return [];
      } catch {
        return [];
      }
      return [{ id: item.id, name: item.name, visible: isImportDisplayed(item) && tileset.show, tileset }];
    }),
    canEnterImmersive: () => (
      viewer.scene.mode === SceneMode.SCENE3D
      && viewer.scene.morphTime === 1
      && !document.body.classList.contains("report-presentation-mode")
    ),
  });
} catch (error) {
  console.error("[Electronic sand table presentation] Module initialization failed without affecting the scene", error);
  const status = document.getElementById("sandPresentationStatus");
  if (status) {
    status.textContent = "地形融合展示初始化失败；电子沙盘原有功能和其他模块不受影响。";
    status.classList.add("error");
  }
}

$("#saveDigitalTwinProject").addEventListener("click", () => {
  try {
    const project = digitalTwinDataCenter.upsertProject({
      id: DIGITAL_TWIN_PROJECT_ID,
      name: value("#digitalTwinProjectName"),
      type: value("#digitalTwinProjectType") as ProjectType,
      status: value("#digitalTwinProjectStatus") as ProjectStatus,
      owner: value("#digitalTwinProjectOwner"),
      description: value("#digitalTwinProjectDescription"),
      tags: ["数字孪生", "工程项目"],
      metadata: { location: value("#digitalTwinProjectLocation") },
    });
    fillDigitalTwinProjectForm(project);
    syncDigitalTwinDataCenter();
    sandTablePresentation?.refresh();
    toast("项目资料已保存");
  } catch (error) {
    toast(error instanceof Error ? error.message : "项目资料保存失败", true);
  }
});

$("#openDigitalTwinOverview").addEventListener("click", () => {
  syncDigitalTwinDataCenter();
  digitalTwinOverview.open();
});

$("#exportDigitalTwinCatalog").addEventListener("click", () => {
  syncDigitalTwinDataCenter();
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    project: digitalTwinDataCenter.getProject(DIGITAL_TWIN_PROJECT_ID),
    resources: digitalTwinDataCenter.queryResources({ projectId: DIGITAL_TWIN_PROJECT_ID }),
    businessRecords: digitalTwinDataCenter.queryBusinessRecords({ projectId: DIGITAL_TWIN_PROJECT_ID }),
    summary: digitalTwinDataCenter.snapshot(),
  };
  const blob = new Blob([JSON.stringify(payload, (key, item) => key === "runtimeResource" ? undefined : item, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `数字孪生数据目录-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  toast("统一数据目录已导出（不包含模型、视频和照片原文件）");
});

if (markupTools) digitalTwinUnsubscribers.push(markupTools.subscribeOverview(scheduleDigitalTwinSync));
if (threeDReport) digitalTwinUnsubscribers.push(threeDReport.subscribeOverview(scheduleDigitalTwinSync));
if (electronicSandTable) digitalTwinUnsubscribers.push(electronicSandTable.subscribeOverview(scheduleDigitalTwinSync));
if (sandTableProjectControl) {
  digitalTwinUnsubscribers.push(sandTableProjectControl.subscribeOverview(() => {
    scheduleDigitalTwinSync();
    sandTablePresentation?.refresh();
  }));
}
digitalTwinSyncReady = true;
syncDigitalTwinDataCenter();

onPageDispose(() => { videoModelOverlay?.destroy(); videoArFusion.destroy(); });
onPageDispose(() => sceneEffectsCoordinator.dispose());
onPageDispose(() => {
  if (electronicSandTableRefreshFrame) window.cancelAnimationFrame(electronicSandTableRefreshFrame);
  electronicSandTableRefreshFrame = 0;
  sandTablePresentation?.dispose();
  sandTableFacilities?.dispose();
  electronicSandTable?.dispose();
  sandTableProjectControl?.dispose();
});
onPageDispose(() => markupTools?.dispose());
onPageDispose(() => threeDReport?.dispose());
onPageDispose(() => {
  for (const tracker of modelQualityTrackers.values()) tracker.dispose();
  modelQualityTrackers.clear(); modelQualityResources.clear(); modelQualitySubscribers.clear();
  if (modelQualityNotifyTimer !== undefined) clearTimeout(modelQualityNotifyTimer);
});
onPageDispose(() => modelLoadController?.abort());
onPageDispose(() => cadLoads.cancelAll());
onPageDispose(() => {
  digitalTwinSyncReady = false;
  window.clearTimeout(digitalTwinSyncTimer);
  for (const unsubscribe of digitalTwinUnsubscribers.splice(0)) unsubscribe();
  digitalTwinOverview.dispose();
});

const failedClippingTiles = new WeakSet<object>();
const disposeRenderErrorRecovery = installRenderErrorRecovery(viewer, {
  record: (_error, details) => {
    console.error("[Cesium render error]", details);
    const camera = viewer.camera.positionCartographic;
    const report = {
      occurredAt: new Date().toISOString(),
      details,
      cesiumVersion: "1.144.0",
      activeModule: document.querySelector<HTMLElement>(".tab.active")?.dataset.tab,
      canvas: { width: viewer.canvas.width, height: viewer.canvas.height, clientWidth: viewer.canvas.clientWidth, clientHeight: viewer.canvas.clientHeight },
      camera: {
        longitude: CesiumMath.toDegrees(camera.longitude),
        latitude: CesiumMath.toDegrees(camera.latitude),
        height: camera.height,
      },
      layers: imports.map((item) => ({
        id: item.id,
        name: item.name,
        kind: item.kind,
        visible: item.visible,
        destroyed: (() => {
          try { return Boolean((item.resource as { isDestroyed?: () => boolean }).isDestroyed?.()); }
          catch { return true; }
        })(),
      })),
    };
    try { localStorage.setItem("cesium-last-render-error-v1", JSON.stringify(report)); } catch { /* Diagnostics are best effort. */ }
    (window as Window & { __CESIUM_LAST_RENDER_ERROR__?: typeof report }).__CESIUM_LAST_RENDER_ERROR__ = report;
    void fetch("/__diagnostics/render-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      keepalive: true,
    }).catch(() => undefined);
  },
  repair: () => {
    const resources = imports.filter(item => isImportAllowed(item) && (item.kind === "Model" || item.kind === "3D Tiles"));
    const detachedClippingResources = recoverSceneClipping([viewer.scene.globe, ...resources.map(item => item.resource as object)], failedClippingTiles);
    const prunedEditorModels = modelEditor.pruneDestroyed();
    let prunedLayers = 0;
    let prunedImagery = 0;
    for (let index = imports.length - 1; index >= 0; index -= 1) {
      const item = imports[index];
      let destroyed = false;
      try { destroyed = Boolean((item.resource as { isDestroyed?: () => boolean }).isDestroyed?.()); }
      catch { destroyed = true; }
      if (!destroyed) continue;
      if (item.kind === "3D Tiles") { disposeModelQuality(item.id, item.resource as Cesium3DTileset); videoArFusion.invalidateProjection("destroyed-model-pruned"); }
      imports.splice(index, 1);
      prunedLayers += 1;
    }
    for (let index = viewer.imageryLayers.length - 1; index >= 0; index -= 1) {
      const layer = viewer.imageryLayers.get(index);
      if (layer.isDestroyed()) { viewer.imageryLayers.remove(layer, false); prunedImagery++; }
    }
    if (prunedLayers) renderLayers();
    console.warn("[Cesium recovery]", { detachedClippingResources, prunedEditorModels, prunedLayers });
    return detachedClippingResources + prunedEditorModels + prunedLayers + prunedImagery;
  },
  canResume: () => {
    // A user can switch to the management-only view while recovery is pending.
    if (managementWorkspace?.isOpen && !managementWorkspace.isSceneOpen) return false;
    const context = viewer.canvas.getContext("webgl2") || viewer.canvas.getContext("webgl");
    return Boolean(context && !context.isContextLost());
  },
  failure: (_error, details) => {
    setStatus("三维渲染已暂停，请查看错误详情");
    // Keep the actual exception visible without requiring the English disclosure.
    viewer.cesiumWidget.showErrorPanel("三维场景渲染发生错误", renderErrorSummaryHtml(details), details);
  },
  recovering: () => {
    setStatus("已修复失效引用，正在恢复场景…");
  },
  recovered: () => {
    setStatus("Cesium 已就绪");
    toast("场景渲染已恢复");
  },
});
onPageDispose(disposeRenderErrorRecovery);

function bindDropzone(zoneSelector: string, inputSelector: string, assign: (file: File) => void) {
  const zone = $(zoneSelector);
  const input = $<HTMLInputElement>(inputSelector);
  zone.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) assign(file);
    input.value = "";
  });
  ["dragenter", "dragover"].forEach((event) => zone.addEventListener(event, (e: Event) => { e.preventDefault(); zone.classList.add("dragging"); }));
  ["dragleave", "drop"].forEach((event) => zone.addEventListener(event, (e: Event) => { e.preventDefault(); zone.classList.remove("dragging"); }));
  zone.addEventListener("drop", (event: DragEvent) => event.dataTransfer?.files[0] && assign(event.dataTransfer.files[0]));
}

function showSelected(zone: HTMLElement, file: File) {
  zone.querySelector("strong")!.textContent = file.name;
  zone.querySelector("small")!.textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · 已选择`;
  zone.classList.add("selected");
}

bindDropzone("#cadDropzone", "#cadFile", (file) => {
  selectedCad = file;
  generatedCadImport = null;
  $("#downloadCadImport").classList.add("hidden");
  $("#loadCad").textContent = file.name.toLowerCase().endsWith(".cadimport") ? "加载 CAD 导入文件" : "生成导入文件并加载";
  showSelected($("#cadDropzone"), file);
});
bindDropzone("#gisDropzone", "#gisFile", (file) => { selectedGis = file; showSelected($("#gisDropzone"), file); });
bindDropzone("#modelDropzone", "#modelFile", (file) => {
  if (modelLoadBusy) return toast("模型正在上传或转换，请先取消当前任务或等待完成", true);
  selectedModelFile = file;
  $<HTMLSelectElement>("#modelPlacement").value="mapPick";
  $("#modelPlacement").dispatchEvent(new Event("change"));
  showSelected($("#modelDropzone"), file);
  updateModelLoadUi(`${file.name} 已选择；加载前将先检查格式与本机转换器。`);
});
type ConverterFormat = "dwg" | "rvt" | "skp";
type ConverterStatusEntry = { available: boolean; reason: string; details?: string[] };
type ConverterStatus = {
  native: string[];
  converters: Record<ConverterFormat, boolean>;
  converterStatus?: Record<ConverterFormat, ConverterStatusEntry>;
  busy?: boolean;
  maxUploadBytes?: number;
};
let modelLoadController: AbortController | null = null;
let modelLoadBusy = false;
let modelPlacementPending = false;
let modelPlacementSaving = false;
const modelPlacementBounds = new Map<string, ModelPlacementBounds | null>();

function updateModelLoadUi(message?: string, error = false) {
  const button = $<HTMLButtonElement>("#loadModel");
  const cancel = $<HTMLButtonElement>("#cancelModelLoad");
  const fileInput = $<HTMLInputElement>("#modelFile");
  button.disabled = modelLoadBusy;
  button.textContent = modelPlacementPending ? "请在场景中点选位置" : modelLoadBusy ? "正在处理模型…" : "导入并放置模型";
  cancel.classList.toggle("hidden", !modelLoadBusy);
  cancel.disabled = !modelLoadBusy || modelPlacementSaving;
  cancel.textContent = modelPlacementPending ? "取消放置" : "取消当前任务";
  $<HTMLButtonElement>("#relocateModel").disabled=modelLoadBusy;
  $<HTMLSelectElement>("#modelPlacement").disabled=modelLoadBusy;
  fileInput.disabled = modelLoadBusy;
  $("#modelDropzone").classList.toggle("busy", modelLoadBusy);
  if (message !== undefined) {
    const status = $("#modelLoadStatus");
    status.textContent = message;
    status.classList.toggle("error-text", error);
  }
}

function renderConverterStatus(status: ConverterStatus) {
  const root = $("#converterStatus");
  const nodes: HTMLElement[] = [];
  const native = document.createElement("span");
  native.className = "available";
  native.textContent = "GLB 原生";
  nodes.push(native);
  for (const format of ["dwg", "rvt", "skp"] as const) {
    const entry = status.converterStatus?.[format];
    const available = entry?.available ?? Boolean(status.converters[format]);
    const badge = document.createElement("span");
    badge.className = available ? "available" : "unavailable";
    badge.textContent = `${format.toUpperCase()} ${available ? "可用" : "不可用"}`;
    badge.title = entry ? [entry.reason, ...(entry.details ?? [])].filter(Boolean).join("；") : "本机转换器未配置或未验证";
    nodes.push(badge);
  }
  if (status.busy) {
    const busy = document.createElement("span");
    busy.className = "unavailable";
    busy.textContent = "转换器忙碌";
    nodes.push(busy);
  }
  root.replaceChildren(...nodes);
}

function waitForModelReady(model: Model, timeoutMs = 30_000, signal?: AbortSignal) {
  if (model.ready) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new DOMException("模型任务已取消", "AbortError"));
  return new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error("模型加载超时，请检查文件是否完整")), timeoutMs);
    const removeReady = model.readyEvent.addEventListener(() => finish());
    const removeError = model.errorEvent.addEventListener((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))));
    const abort = () => finish(new DOMException("模型任务已取消", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    const finish = (error?: Error) => {
      window.clearTimeout(timeout);
      removeReady();
      removeError();
      signal?.removeEventListener("abort", abort);
      if (error) reject(error); else resolve();
    };
    viewer.scene.requestRender();
  });
}
async function refreshConverterStatus(signal?: AbortSignal) {
  try {
    const response = await fetch("/__models/status", { cache: "no-store", signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const status = await response.json() as ConverterStatus;
    renderConverterStatus(status);
    return status;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    $("#converterStatus").textContent = "无法读取本机转换器状态";
    return null;
  }
}
void refreshConverterStatus();

async function pickModelLocation(model: Model, controller: AbortController): Promise<Cartesian3> {
  const drawing = document.querySelector<HTMLButtonElement>("#markupCancelDrawing");
  if (drawing && !drawing.disabled) throw new Error("请先完成或取消当前标绘，再放置模型");
  if (managementWorkspace && !managementWorkspace.prepareWorkbenchNavigation()) throw new Error("请先保存或取消当前机械编辑，再放置模型");
  const restores: Array<() => void> = [];
  const wasShown = model.show;
  try {
    restores.push(modelEditor.suspendInteractions());
    digitalTwinOverview.close(); electronicSandTable?.stopTour();
    sandTablePresentation?.deactivate(); sandTableFacilities?.deactivate();
    viewer.camera.cancelFlight();
    // A temporary model must not intercept the user's click on the target surface.
    model.show = false;
    viewer.scene.requestRender();
    modelPlacementPending = true;
    $("#modelPlacementPrompt").hidden = false;
    document.body.classList.add("model-placement-active");
    updateModelLoadUi("请在场景中点击模型底部的放置位置；可先移动或缩放视图，Esc 取消。");
    return await beginPickPlacement(viewer, {
      signal: controller.signal,
      onInvalidPick: () => updateModelLoadUi("未选中有效位置，请点击地面、地形或已有实景模型。", true),
    });
  } finally {
    if (!model.isDestroyed()) model.show = wasShown;
    for (const restore of restores.reverse()) restore();
    modelPlacementPending = false;
    $("#modelPlacementPrompt").hidden = true;
    document.body.classList.remove("model-placement-active");
    viewer.scene.requestRender();
  }
}

$("#cancelModelPlacement").addEventListener("click", () => modelLoadController?.abort());
$("#applyModelTransform").addEventListener("click", () => {
  if (modelLoadBusy) return;
  if (!canEditModel()) return toast("当前账号没有模型编辑权限", true);
  const values = ["East", "North", "Up", "Heading"].map(key => {
    const text = value(`#modelEdit${key}`).trim();
    return text === "" ? NaN : Number(text);
  });
  if (!values.every(Number.isFinite)) return toast("请输入有效的平移距离和旋转角度", true);
  if (modelEditor.setTransform({ east: values[0], north: values[1], up: values[2], heading: CesiumMath.toRadians(values[3]) })) toast("位置已调整，正在自动保存");
});
$("#locateEditingModel").addEventListener("click", () => {
  const selected = modelEditor.getSelected();
  if (selected && !selected.model.isDestroyed()) viewer.camera.flyToBoundingSphere(selected.model.boundingSphere, { duration: 1 });
});
$("#relocateModel").addEventListener("click", async () => {
  if (modelLoadBusy) return;
  if (!canEditModel()) return toast("当前账号没有模型编辑权限", true);
  const context = getPhotogrammetryContextKey();
  const selected = modelEditor.getSelected();
  if (!selected || selected.model.isDestroyed()) return;
  const controller = new AbortController();
  modelLoadController = controller; modelLoadBusy = true;
  updateModelLoadUi("正在准备重新放置模型…");
  try {
    let bounds = modelPlacementBounds.get(selected.id);
    if (bounds === undefined) {
      const record = projectLibrary?.records.get(selected.id);
      const url = record?.files.data?.url ?? record?.files.source?.url;
      bounds = url ? await fetchGlbPlacementBounds(url, { signal: controller.signal }) : null;
      modelPlacementBounds.set(selected.id, bounds);
    }
    const target = await pickModelLocation(selected.model, controller);
    if (controller.signal.aborted || selected.model.isDestroyed() || !canEditModel() || context !== getPhotogrammetryContextKey()) throw new DOMException("放置已取消", "AbortError");
    const matrix = createAnchoredModelMatrix(selected.model, target, 0, bounds);
    const oldCenter = Matrix4.multiplyByPoint(Matrix4.inverse(selected.model.modelMatrix, new Matrix4()), selected.model.boundingSphere.center, new Cartesian3());
    const center = Matrix4.multiplyByPoint(matrix, oldCenter, new Cartesian3());
    if (!modelEditor.relocate(selected.id, matrix, center)) throw new Error("模型已移除，无法重新放置");
    viewer.camera.flyToBoundingSphere(selected.model.boundingSphere, { duration: 1 });
    updateModelLoadUi("模型已重新放置，调整数值已归零，正在自动保存。");
  } catch (error) {
    const cancelled = controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
    updateModelLoadUi(cancelled ? "已取消重新放置，模型位置保持不变" : error instanceof Error ? error.message : "重新放置失败", !cancelled);
  } finally {
    if (modelLoadController === controller) modelLoadController = null;
    modelLoadBusy = false; updateModelLoadUi();
  }
});

$("#cancelModelLoad").addEventListener("click", () => {
  if (!modelLoadController || modelPlacementSaving) return;
  modelLoadController.abort();
  updateModelLoadUi("正在取消上传或转换任务…");
});

$("#modelPlacement").addEventListener("change", () => {
  const placement = value("#modelPlacement");
  $("#modelCustomFields").classList.toggle("hidden", placement !== "customGeo");
  $("#modelPickHint").classList.toggle("hidden", placement !== "mapPick");
  $("#modelGaussFields").classList.toggle("hidden", placement !== "customGauss");
  $("#modelCoordinateHint").classList.toggle("hidden", placement !== "coordinates");
});

function updateModelZoneNumber() {
  try {
    const longitude = parseLongitude(value("#modelCentralMeridian"));
    $<HTMLInputElement>("#modelZoneNumber").value = String(inferredZoneNumber(longitude, numeric("#modelZoneWidth", 3) as 3 | 6));
  } catch { /* Keep the last valid zone until input is complete. */ }
}
$("#modelCentralMeridian").addEventListener("input", updateModelZoneNumber);
$("#modelZoneWidth").addEventListener("change", updateModelZoneNumber);

$("#loadModel").addEventListener("click", async () => {
  try { await Promise.all([projectLibrary?.catalogueReady, readyForCameraAccount()]); }
  catch { return toast("未能确认工程和账号，请稍后重试", true); }
  if (modelLoadBusy) return;
  if (!canEditModel()) return toast("当前账号没有模型导入权限", true);
  const context = getPhotogrammetryContextKey();
  if (!selectedModelFile) return toast("请先选择 DWG、RVT、SKP 或 GLB 文件", true);
  const extension = selectedModelFile.name.split(".").pop()?.toLowerCase() ?? "";
  if (!["dwg", "rvt", "skp", "glb"].includes(extension)) return toast("仅支持 DWG、RVT、SKP 和 GLB", true);
  const sourceFile=selectedModelFile;
  const selectedPlacement=value("#modelPlacement");
  let canLocate = reserveImportCamera();
  let previewUrl: string | undefined;
  const controller = new AbortController();
  let stagedModel: Model | undefined;
  modelLoadController = controller;
  modelLoadBusy = true;
  updateModelLoadUi("正在检查本机模型转换能力…");
  try {
    const converterStatus = await refreshConverterStatus(controller.signal);
    const maxUploadBytes = converterStatus?.maxUploadBytes ?? 1024 * 1024 * 1024;
    if (sourceFile.size > maxUploadBytes) {
      throw new Error(`模型文件超过 ${(maxUploadBytes / 1024 / 1024 / 1024).toFixed(0)}GB 限制，未开始上传`);
    }
    if (extension !== "glb") {
      const format = extension as ConverterFormat;
      const entry = converterStatus?.converterStatus?.[format];
      const available = entry?.available ?? Boolean(converterStatus?.converters?.[format]);
      if (!available) {
        const reason = entry?.reason || `${format.toUpperCase()} 本机转换器未配置或未验证`;
        const details = entry?.details?.length ? `（${entry.details.join("；")}）` : "";
        throw new Error(`${reason}${details}。文件未上传。`);
      }
      if (converterStatus?.busy) throw new Error("本机已有模型正在转换，请等待当前任务结束后再试");
    }
    if (controller.signal.aborted) throw new DOMException("模型任务已取消", "AbortError");
    setStatus(extension === "glb" ? "正在加载三维模型…" : `正在转换 ${extension.toUpperCase()}…`);
    updateModelLoadUi(extension === "glb" ? "正在校验并加载 GLB…" : `正在上传并转换 ${extension.toUpperCase()}；可随时取消。`);
    let result: { ok: boolean; url?: string; converted?: boolean; error?: string; warnings?: string[] };
    if (extension === "glb") {
      previewUrl = await previewNativeGlb(sourceFile, controller.signal);
      result = { ok: true, url: previewUrl, converted: false };
    } else {
      const response = await fetch(`/__models/import?extension=${encodeURIComponent(extension)}&name=${encodeURIComponent(sourceFile.name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: sourceFile,
        signal: controller.signal,
      });
      result = await response.json().catch(() => ({ ok: false, error: `模型服务返回了无法识别的结果（HTTP ${response.status}）` }));
    }
    if (!result.ok || !result.url) throw new Error(result.error || "模型转换失败");
    if (controller.signal.aborted) throw new DOMException("模型任务已取消", "AbortError");
    const placement = selectedPlacement;
    let modelMatrix = Matrix4.clone(Matrix4.IDENTITY);
    let modelScale = numeric("#modelScale", 1);
    if (placement === "mapPick") {
      modelMatrix=Transforms.eastNorthUpToFixedFrame(getPlacementPreviewPosition(viewer));
    } else if (placement === "customGeo") {
      modelMatrix = Transforms.headingPitchRollToFixedFrame(Cartesian3.fromDegrees(numeric("#modelLon"), numeric("#modelLat"), numeric("#modelHeight")), new HeadingPitchRoll(CesiumMath.toRadians(numeric("#modelHeading")), 0, 0));
    } else if (placement === "customGauss") {
      const centralMeridian = parseLongitude(value("#modelCentralMeridian"));
      const [longitude, latitude] = gaussKrugerToWgs84(numeric("#modelNorthing"), numeric("#modelEasting"), {
        centralMeridian,
        ellipsoid: value("#modelGaussEllipsoid") as GaussEllipsoid,
        axisOrder: "northEast" as GaussAxisOrder,
        hasZonePrefix: $<HTMLInputElement>("#modelZonePrefix").checked,
        zoneNumber: numeric("#modelZoneNumber"),
      });
      modelMatrix = Transforms.headingPitchRollToFixedFrame(Cartesian3.fromDegrees(longitude, latitude, numeric("#modelGaussHeight")), new HeadingPitchRoll(CesiumMath.toRadians(numeric("#modelGaussHeading")), 0, 0));
      modelScale = numeric("#modelGaussScale", 1);
    }
    if(!Number.isFinite(modelScale)||modelScale<=0)throw new Error("模型比例必须是大于 0 的有效数字");
    const bounds=placement==="mapPick" ? await fetchGlbPlacementBounds(extension === "glb" ? sourceFile : result.url,{signal:controller.signal}) : null;
    const id = crypto.randomUUID();
    const model = await Model.fromGltfAsync({ url: result.url, modelMatrix, scale: modelScale, minimumPixelSize: 0, id: { engineeringModelId: id } });
    stagedModel=model;
    if(controller.signal.aborted){model.destroy();stagedModel=undefined;throw new DOMException("模型任务已取消","AbortError");}
    viewer.scene.primitives.add(model);
    try { await waitForModelReady(model, 30_000, controller.signal); }
    catch (error) { throw error; }
    if(placement==="mapPick") {
      const target=await pickModelLocation(model,controller);
      canLocate = reserveImportCamera();
      model.modelMatrix=createAnchoredModelMatrix(model,target,0,bounds);
      viewer.scene.requestRender();
    }
    if(controller.signal.aborted)throw new DOMException("模型任务已取消","AbortError");
    if (context !== getPhotogrammetryContextKey() || !canEditModel()) throw new Error("工程或账号权限已变化，请重新导入。");
    modelPlacementSaving=true;updateModelLoadUi("位置已选定，正在保存模型和放置位置…");
    try {
      await projectLibrary!.save(id, sourceFile.name, "Model", {
        matrix: Matrix4.toArray(model.modelMatrix), scale: model.scale,
      }, { source: { name: sourceFile.name, blob: sourceFile } },
      extension === "glb" ? undefined : { type: "model", url: result.url });
    } catch (error) { throw error; }
    if (context !== getPhotogrammetryContextKey() || !canEditModel()) throw new Error("已保存到原工程，账号切换后已停止加载。");
    stagedModel=undefined;
    modelPlacementBounds.set(id,bounds);
    addImport(sourceFile.name, "Model", model, id);
    modelEditor.add(id, sourceFile.name, model);
    if (canLocate()) viewer.camera.flyToBoundingSphere(model.boundingSphere, { duration: 1.5 });
    const warnings = Array.isArray(result.warnings) ? result.warnings.filter(item => typeof item === "string").join("；") : "";
    updateModelLoadUi(`${sourceFile.name} 已放置并保存；需要修改时，请在场景显示中点击“调整位置”。${warnings ? ` 转换提示：${warnings}` : ""}`);
    toast(result.converted ? `${extension.toUpperCase()} 已转换并放置，位置已锁定` : "模型已加载，点击“调整位置”后可编辑");
  } catch (error) {
    const cancelled = controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
    const rawMessage = error instanceof Error ? error.message : "模型加载失败";
    const isGaussianSpzError = /SPZ|KHR_gaussian_splatting/i.test(rawMessage);
    const message = cancelled
      ? "模型导入或放置已取消，未加入场景资料"
      : isGaussianSpzError
        ? `${rawMessage}（提示：这是 3D 高斯泼溅文件，请切换到“数据资源中心 → 高斯泼溅”面板导入，系统会自动安全切片加载。）`
        : rawMessage;
    updateModelLoadUi(message, !cancelled);
    toast(message, !cancelled);
  }
  finally {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    if (modelLoadController === controller) modelLoadController = null;
    if(stagedModel&&!stagedModel.isDestroyed())viewer.scene.primitives.remove(stagedModel);
    modelPlacementPending=false;modelPlacementSaving=false;
    $("#modelPlacementPrompt").hidden=true;
    modelLoadBusy = false;
    updateModelLoadUi();
    setStatus("Cesium 已就绪");
    void refreshConverterStatus();
  }
});

// Capture before older modules' tab handlers: neither module may discard the other's draft.
let workbenchNavigationGeneration = 0;
let importCameraRevision = 0;
const abandonImportCamera = () => { ++importCameraRevision; };
const stopImportCameraMove = viewer.camera.moveStart.addEventListener(abandonImportCamera);
const importGestures = new AbortController();
for (const event of ['pointerdown', 'wheel', 'keydown']) {
  viewer.canvas.addEventListener(event, abandonImportCamera, { passive: true, signal: importGestures.signal });
}
onPageDispose(() => { stopImportCameraMove(); importGestures.abort(); abandonImportCamera(); });
/** An import can finish in the background but cannot take back a newer camera. */
function reserveImportCamera(): () => boolean {
  const revision = ++importCameraRevision, navigation = workbenchNavigationGeneration, context = getSceneLibraryContextKey();
  return () => revision === importCameraRevision && navigation === workbenchNavigationGeneration
    && !viewer.isDestroyed() && !scenePresentation?.isOpen && !managementWorkspace?.isOpen && !videoModelOverlay?.active
    && viewer.scene.mode !== SceneMode.MORPHING && context === getSceneLibraryContextKey();
}
let requestedMachineryRecord: string | undefined;
let requestedRailDisplayObject: {kind: string; id: string} | undefined;
document.addEventListener('click', event => {
  const mapTool = (event.target as Element).closest<HTMLElement>('#openSurfaceEdit,#openEngineeringComponents');
  if (mapTool && undergroundPipelines && (undergroundPipelines.hasDraft || undergroundPipelines.isPicking || undergroundPipelines.isBusy)
    && !canLeaveWorkbench()) { event.preventDefault(); event.stopImmediatePropagation(); return; }
  const target = (event.target as Element).closest<HTMLElement>('.tab,#openMarkupWorkspace,#openWorkbenchMachinery,[data-machinery-action="edit"]');
  if (!target || managementWorkspace?.isOpen) return;
  if (!canLeaveWorkbench(target.dataset.tab)) {
    requestedMachineryRecord = undefined; requestedRailDisplayObject = undefined;
    event.preventDefault(); event.stopImmediatePropagation(); return;
  }
  setWorkbenchDock('editor');
  const machineryEntry = ['machinery', 'rail-safety'].includes(target.dataset.tab || '') || target.id === 'openWorkbenchMachinery' || target.dataset.machineryAction === 'edit';
  const markupDraft = document.querySelector<HTMLButtonElement>('#markupCancelDrawing');
  if (machineryEntry && markupDraft && !markupDraft.disabled) {
    event.preventDefault(); event.stopImmediatePropagation(); toast('请先完成或取消当前标绘，再打开施工机械。', true); return;
  }
  if (!machineryEntry && managementWorkspace && !managementWorkspace.prepareWorkbenchNavigation()) {
    event.preventDefault(); event.stopImmediatePropagation(); return;
  }
  if (target.dataset.tab !== "videoar") videoModelOverlay?.setPanelActive(false);
  if (target.dataset.tab !== "models") { modelEditor.endEditing(); modelAppearancePanel.close(); }
  ++workbenchNavigationGeneration;
}, true);

document.querySelectorAll<HTMLButtonElement>(".tab").forEach((tab) => tab.addEventListener("click", async () => {
  if (tab.dataset.tab === 'machinery') {
    const navigation = workbenchNavigationGeneration, recordId = requestedMachineryRecord; requestedMachineryRecord = undefined;
    try {
      const workspace = await ensureManagementWorkspace();
      if (navigation !== workbenchNavigationGeneration || !await workspace.openWorkbenchMachinery(recordId, () => navigation === workbenchNavigationGeneration)) return;
      if (navigation !== workbenchNavigationGeneration) return;
    } catch (error) { toast(error instanceof Error ? error.message : String(error), true); return; }
  } else if (tab.dataset.tab === 'rail-safety') {
    const navigation = workbenchNavigationGeneration, requested = requestedRailDisplayObject;
    requestedRailDisplayObject = undefined;
    try {
      const workspace = await ensureManagementWorkspace();
      if (navigation !== workbenchNavigationGeneration || !await workspace.openWorkbenchRailSafety(() => navigation === workbenchNavigationGeneration)) return;
      if (navigation !== workbenchNavigationGeneration) return;
      if (requested) workspace.selectRailDisplayObject(requested.kind, requested.id);
    } catch (error) { toast(error instanceof Error ? error.message : String(error), true); return; }
  } else if (managementWorkspace && !managementWorkspace.prepareWorkbenchNavigation()) return;
  setWorkbenchDock("editor");
  const previousTab = document.querySelector<HTMLButtonElement>(".tab.active")?.dataset.tab;
  const leavingSandTable = previousTab === "sandtable"
    && tab.dataset.tab !== "sandtable";
  if (tab.dataset.tab !== "sandtable") {
    electronicSandTable?.stopTour();
    if (leavingSandTable) {
      try { viewer.camera.cancelFlight(); } catch { /* A completed flight needs no cleanup. */ }
    }
    sandTablePresentation?.deactivate();
    sandTableFacilities?.deactivate();
  }
  else {
    electronicSandTable?.refreshLayers();
    sandTableProjectControl?.refreshLayers();
    sandTablePresentation?.activate();
    sandTableFacilities?.activate();
    sandTablePresentation?.refresh();
  }
  videoArFusion.setPanelActive(false);
  videoModelOverlay?.setPanelActive(tab.dataset.tab === "videoar");
  document.querySelectorAll(".tab,.panel").forEach((element) => element.classList.remove("active"));
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((item) => item.removeAttribute("aria-current"));
  tab.classList.add("active");
  tab.setAttribute("aria-current", "page");
  $(`[data-panel="${tab.dataset.tab}"]`).classList.add("active");
  const activeToolTitle = document.querySelector<HTMLElement>("#activeToolTitle");
  if (activeToolTitle) activeToolTitle.textContent = tab.dataset.label ?? tab.textContent?.trim() ?? "当前功能";
  if (tab.dataset.tab === "temporary-works") temporaryWorks?.open();
  if (tab.dataset.tab === "underground-pipelines") undergroundPipelines?.open();
  if (tab.dataset.tab === "gaussian-splats") void gaussianSplats?.open();
  if (tab.dataset.tab === "live-cameras") {
    const id = requestedCameraSetupId;
    const navigation = workbenchNavigationGeneration;
    const host = $('[data-panel="live-cameras"]');
    liveCameraSetup?.close();
    host.textContent = '正在读取监控机位…';
    liveCameraSetup ??= new LiveCameraSetup(host, {
      capturePose: () => captureLiveCameraPose(viewer), getContext: liveCameraAccess,
    });
    void readyForCameraAccount().then(async () => {
      if (navigation === workbenchNavigationGeneration && !scenePresentation?.isOpen) await liveCameraSetup?.open(id);
    }).catch(error => { if (navigation === workbenchNavigationGeneration) toast(String(error), true); });
  } else liveCameraSetup?.close();
  if (tab.dataset.tab === "overview") {
    syncDigitalTwinDataCenter();
    digitalTwinOverview.open();
  } else if (digitalTwinOverview.isOpen) {
    digitalTwinOverview.close();
  }
}));

$("#cadMode").addEventListener("change", () => {
  const mode = value("#cadMode");
  $("#localFields").classList.toggle("hidden", mode !== "local");
  $("#crsFields").classList.toggle("hidden", mode !== "crs");
  $("#gaussFields").classList.toggle("hidden", mode !== "gaussKruger");
});

$("#cadDisplayMode").addEventListener("change", () => {
  const mode = value("#cadDisplayMode") as CadDisplayMode;
  $("#cadDisplayHint").textContent = mode === "terrain"
    ? "忽略 CAD 原始 Z 值，将线、面和文字贴到地球或地形表面。"
    : mode === "model"
      ? "投影到已加载的倾斜摄影或三维模型表面；请先加载模型，再加载 CAD。"
      : "保持 CAD 原始 Z 坐标和设置的高程。";
});

function updateZoneNumber() {
  try {
    const longitude = parseLongitude(value("#centralMeridian"));
    $<HTMLInputElement>("#zoneNumber").value = String(inferredZoneNumber(longitude, numeric("#zoneWidth", 3) as 3 | 6));
  } catch { /* Keep the last valid zone until input is complete. */ }
}
$("#centralMeridian").addEventListener("input", updateZoneNumber);
$("#zoneWidth").addEventListener("change", updateZoneNumber);
updateZoneNumber();
updateModelZoneNumber();

$("#loadCad").addEventListener("click", async () => {
  if (cadLoadBusy) return;
  if (!selectedCad) return toast("请先选择 DWG 或 .cadimport 文件", true);
  const cadFile = selectedCad;
  const cadId = crypto.randomUUID();
  const lowerName = cadFile.name.toLowerCase();
  if (!lowerName.endsWith(".dwg") && !lowerName.endsWith(".cadimport")) return toast("CAD 图纸只接受 DWG 或 .cadimport 文件", true);
  const mode = value("#cadMode");
  let options: CadCoordinateOptions;
  if (mode === "local") {
    options = { mode: "local", longitude: numeric("#anchorLon"), latitude: numeric("#anchorLat"), altitude: numeric("#anchorAlt"), referenceX: numeric("#referenceX"), referenceY: numeric("#referenceY"), rotation: numeric("#cadRotation"), scale: numeric("#cadScale", 1) };
  } else if (mode === "gaussKruger") {
    let centralMeridian: number;
    try { centralMeridian = parseLongitude(value("#centralMeridian")); }
    catch (error) { return toast(error instanceof Error ? error.message : "中央子午线格式错误", true); }
    options = { mode: "gaussKruger", centralMeridian, ellipsoid: value("#gaussEllipsoid") as "GRS80" | "WGS84" | "IAU76" | "krass", axisOrder: value("#gaussAxis") as "eastNorth" | "northEast", hasZonePrefix: $<HTMLInputElement>("#zonePrefix").checked, zoneNumber: numeric("#zoneNumber"), heightOffset: numeric("#gaussHeight") };
  } else {
    options = { mode: "crs", sourceCrs: value("#sourceCrs"), heightOffset: numeric("#cadHeight") };
  }
  const displayMode = value("#cadDisplayMode") as CadDisplayMode;
  const loadButton = $<HTMLButtonElement>("#loadCad");
  const controller = new AbortController();
  const load = cadLoads.begin(cadId, cadFile.name, true, controller);
  projectLibrary?.markSceneInteraction();
  const canLocate = reserveImportCamera();
  const progress = (message: string) => { load.progress(message); setStatus(message); };
  cadLoadController = controller;
  cadLoadBusy = true;
  loadButton.disabled = true;
  let savedNewCad = false, committed = false;
  let cadDataBlob: Blob = cadFile;
  try {
    await projectLibrary?.catalogueReady;
    load.check();
    let imported: CadImportPackage;
    if (lowerName.endsWith(".dwg")) {
      progress("正在本地解析 DWG 并生成导入文件…");
      const generated = await createCadImportFromDwgInWorker(cadFile, progress, controller.signal);
      imported = generated.value;
      cadDataBlob = generated.blob;
      generatedCadImport = { name: cadImportFileName(cadFile.name), blob: generated.blob };
      $("#downloadCadImport").classList.remove("hidden");
    } else {
      progress("正在读取 CAD 导入文件…");
      imported = await readCadImportInWorker(cadFile, progress, controller.signal);
    }
    if (controller.signal.aborted) throw new DOMException("CAD 加载已取消", "AbortError");
    load.name = imported.source.name;
    progress("正在将 CAD 放置到地球上…");
    if (displayMode === "model" && !imports.some((item) => item.kind === "3D Tiles" || item.kind === "Model")) {
      throw new Error("依附模型模式需要先加载倾斜摄影或三维模型");
    }
    let clampedVertices = 0;
    const hasTileset = imports.some((item) => item.kind === "3D Tiles");
    const hasOrdinaryModel = imports.some((item) => item.kind === "Model");
    const requiresOrdinaryModelSampling = displayMode === "model" && !hasTileset && hasOrdinaryModel;
    let cadBoundingSphere: ImportRecord["boundingSphere"];
    let featureCount = 0;
    let runtimeSkipped = 0;
    let readyResource: unknown;
    let representation: ImportRecord['representation'];

    if (requiresOrdinaryModelSampling) {
      // Ordinary glTF/GLB models cannot classify GroundPrimitives. Keep the
      // existing sampled Entity path only for this compatibility case.
      const dataSource = await loadCadImport(
        imported,
        options,
        displayMode,
        (completed, total) => progress(`正在分批放置 CAD… ${Math.round(completed / total * 100)}%`),
        async (created) => {
          load.attach(created, () => { viewer.dataSources.remove(created, true); });
          await viewer.dataSources.add(created);
          load.check();
        },
        controller.signal,
      );
      progress("正在分批将 CAD 依附到模型表面…");
      const clampResult = await clampCadToScene(dataSource, viewer.scene, {
        signal: controller.signal, objectsToExclude: getCadModelSamplingExclusions(imports),
      });
      clampedVertices = clampResult.clamped;
      useSampledCadHeights(dataSource);
      cadBoundingSphere = getCadBoundingSphere(dataSource);
      featureCount = dataSource.entities.values.length;
      readyResource = dataSource; representation = 'dataSource';
    } else {
      const result = await loadCadPrimitiveCollection(imported, options, {
        displayMode,
        scene: viewer.scene,
        isRenderActive: () => viewer.useDefaultRenderLoop,
        signal: controller.signal,
        batchSize: 2000,
        primitiveBatchSize: 1000,
        onProgress: (completed, total) => progress(`正在批量绘制 CAD… ${Math.round(completed / total * 100)}%`),
        beforePopulate: (created) => {
          load.attach(created, () => {
            const removed = viewer.scene.primitives.remove(created);
            if (!removed && !created.isDestroyed()) created.destroy();
          });
          viewer.scene.primitives.add(created);
          viewer.scene.requestRender();
        },
      });
      cadBoundingSphere = result.boundingSphere;
      featureCount = result.featureCount;
      runtimeSkipped = result.skippedCount;
      readyResource = result.collection; representation = 'primitive';
    }
    load.check();
    progress('CAD 绘制完成，正在保存工程资料…');
    await projectLibrary!.save(cadId, imported.source.name, "CAD", { coordinates: options, displayMode }, {
      source: { name: cadFile.name, blob: cadFile },
      data: { name: lowerName.endsWith(".cadimport") ? cadFile.name : cadImportFileName(cadFile.name), blob: cadDataBlob },
    });
    savedNewCad = true;
    load.check();
    load.commit(() => addImport(imported.source.name, "CAD", readyResource, cadId, {
      representation, boundingSphere: cadBoundingSphere, visible: load.visible,
    }));
    committed = true;
    if (cadBoundingSphere && canLocate()) viewer.camera.flyToBoundingSphere(cadBoundingSphere, { duration: 1.2 });
    const skipped = imported.statistics.skippedEntities + imported.statistics.unknownEntities + runtimeSkipped;
    const hidden = imported.statistics.hiddenEntities ?? 0;
    const legacyNotice = lowerName.endsWith(".cadimport") && imported.version === 1
      ? "；该文件由旧版生成，建议用原 DWG 重新生成以修正圆弧和隐藏图层"
      : "";
    const modeLabel = displayMode === "terrain"
      ? "，已紧贴地表"
      : displayMode === "model"
        ? hasTileset
          ? "，已启用倾斜摄影实时贴附"
          : `，已依附普通模型（采样全部 ${clampedVertices} 个顶点）`
        : "";
    toast(`CAD 已加载：${featureCount} 个对象${modeLabel}${hidden ? `，已忽略 ${hidden} 个冻结/关闭图层对象` : ""}${skipped ? `，${skipped} 个复杂或无效对象未展开` : ""}${legacyNotice}`);
  } catch (error) {
    if (savedNewCad && !committed) {
      try { await projectLibrary!.discardNewCad(cadId); }
      catch (cleanupError) { toast(`本次 CAD 未完成加载，清理未完成，请在本机资料库重试：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`, true); }
    }
    load.fail();
    if (!(error instanceof DOMException && error.name === "AbortError") && !controller.signal.aborted) {
      toast(error instanceof Error ? error.message : "CAD 加载失败", true);
    }
  }
  finally {
    load.fail();
    if (cadLoadController === controller) cadLoadController = null;
    cadLoadBusy = false;
    loadButton.disabled = false;
    setStatus("Cesium 已就绪");
  }
});

$("#downloadCadImport").addEventListener("click", () => {
  if (!generatedCadImport) return toast("请先从 DWG 生成导入文件", true);
  const url = URL.createObjectURL(generatedCadImport.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = generatedCadImport.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已生成 ${generatedCadImport.name}`);
});

function tilesetOptions(): TilesetOptions {
  return { longitudeOffset: numeric("#tilesLon"), latitudeOffset: numeric("#tilesLat"), heightOffset: numeric("#tilesHeight"), maximumScreenSpaceError: numeric("#tilesSse", 4) };
}

type TilesQuality = "balanced" | "high" | "ultra" | "custom";
const tilesQualityPresets: Record<Exclude<TilesQuality, "custom">, number> = { balanced: 12, high: 4, ultra: 1 };

function selectedTilesQuality(): TilesQuality {
  return $<HTMLSelectElement>("#tilesQuality").value as TilesQuality;
}

function configureTilesetQuality(tileset: Cesium3DTileset, initialLoad = false) {
  const quality = selectedTilesQuality();
  const highDetail = quality !== "balanced";
  const targetError = Math.max(0.5, numeric("#tilesSse", 4));
  tileset.maximumScreenSpaceError = initialLoad ? Math.max(20, targetError) : targetError;
  tileset.dynamicScreenSpaceError = quality === "balanced";
  tileset.foveatedScreenSpaceError = true;
  tileset.foveatedTimeDelay = 0.1;
  tileset.skipLevelOfDetail = true;
  tileset.preferLeaves = false;
  tileset.progressiveResolutionHeightFraction = 0.3;
  viewer.useBrowserRecommendedResolution = !highDetail;
  viewer.resolutionScale = quality === "ultra" ? 1.15 : 1;
  if (!initialLoad) modelQualityResources.get(tileset)?.setTarget(quality, targetError);
  videoArFusion.invalidateProjection("model-quality-changed");
  viewer.scene.requestRender();
}

function applyTilesQuality(updateLoaded = true) {
  const quality = selectedTilesQuality();
  if (quality !== "custom") $<HTMLInputElement>("#tilesSse").value = String(tilesQualityPresets[quality]);
  if (updateLoaded) {
    imports.filter((item) => item.kind === "3D Tiles").forEach((item) => {
      configureTilesetQuality(item.resource as Cesium3DTileset);
      projectLibrary?.queueUpdate(item.id, { settings: {
        quality, tiles: { ...(projectLibrary.records.get(item.id)?.settings.tiles ?? tilesetOptions()),
          maximumScreenSpaceError: numeric("#tilesSse", 4) },
      } });
    });
  }
}

$("#tilesQuality").addEventListener("change", () => {
  applyTilesQuality();
  toast(`倾斜摄影清晰度已切换为${$<HTMLSelectElement>("#tilesQuality").selectedOptions[0].text}`);
});
$("#tilesSse").addEventListener("input", () => {
  $<HTMLSelectElement>("#tilesQuality").value = "custom";
  applyTilesQuality();
});

type LocalTilesResponse = {
  ok: true;
  url: string;
  entry: string;
  candidateCount: number;
  topLevelCount: number;
  aggregate: boolean;
} | { ok: false; error: string; detected?: string[] };

const LOCAL_CC_PATH_KEY = "cesium-local-cc-folder-v1";
let tilesLoadBusy = false;
const ccFolderInput = $<HTMLInputElement>("#ccFolderPath");
try { ccFolderInput.value = localStorage.getItem(LOCAL_CC_PATH_KEY) ?? ""; } catch { /* Storage is optional. */ }
ccFolderInput.addEventListener("change", () => {
  try { localStorage.setItem(LOCAL_CC_PATH_KEY, ccFolderInput.value.trim()); } catch { /* Storage is optional. */ }
});

function setTilesLoadBusy(busy: boolean) {
  tilesLoadBusy = busy;
  $<HTMLButtonElement>("#loadCcFolder").disabled = busy;
  $<HTMLButtonElement>("#loadTiles").disabled = busy;
}

async function mountLocalTiles(folderPath: string) {
  setStatus("正在检测 CC 目录…");
  const response = await fetch("/__local_tiles/mount", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: folderPath }),
  });
  let result: LocalTilesResponse;
  try { result = await response.json() as LocalTilesResponse; }
  catch { throw new Error(`目录服务返回异常（HTTP ${response.status}），请重新启动 Cesium 后再试`); }
  if (!result.ok) {
    const scanStatus = $("#ccScanStatus");
    scanStatus.classList.remove("hidden");
    scanStatus.innerHTML = "";
    const message = document.createElement("span");
    message.className = "unavailable";
    message.textContent = result.error;
    scanStatus.append(message);
    throw new Error(result.error);
  }
  $<HTMLInputElement>("#tilesUrl").value = result.url;
  try { localStorage.setItem(LOCAL_CC_PATH_KEY, folderPath); } catch { /* Storage is optional. */ }
  const scanStatus = $("#ccScanStatus");
  scanStatus.classList.remove("hidden");
  scanStatus.innerHTML = result.aggregate
    ? `<span class="available">已自动汇总 ${result.topLevelCount} 个瓦片入口</span><span>共检查 ${result.candidateCount} 个有效 JSON</span>`
    : `<span class="available">已识别总入口</span><span>共检查 ${result.candidateCount} 个有效 JSON</span>`;
  return result;
}

function normalizedTilesSource(url: string, assetId: number, localFolderPath?: string) {
  if (localFolderPath) return `folder:${localFolderPath.replace(/[\\/]+$/, "").toLocaleLowerCase()}`;
  if (assetId) return `ion:${assetId}`;
  return `url:${url}`;
}

async function createAndLoadTileset(url: string, assetId: number, canLocate: () => boolean, localFolderPath?: string, entry?: string) {
  if (!url && !assetId) throw new Error("请填写 tileset.json 地址或 ion Asset ID");
  if (assetId && !token) throw new Error("使用 ion Asset ID 前，请在 .env.local 中配置 VITE_CESIUM_ION_TOKEN");
  const sourceKey = normalizedTilesSource(url, assetId, localFolderPath);
  const existingId = tilesetSourceIds.get(sourceKey) ?? [...(projectLibrary?.records.values() ?? [])].find(record =>
    record.kind === "3D Tiles" && normalizedTilesSource(record.settings.url ?? "", record.settings.assetId ?? 0, record.settings.localPath) === sourceKey)?.id;
  const existing = existingId ? imports.find((item) => item.id === existingId && item.kind === "3D Tiles") : undefined;
  if (existing) {
    const existingTileset = existing.resource as Cesium3DTileset;
    if (!existingTileset.isDestroyed()) {
      setImportVisibility(existing, true);
      if (canLocate()) {
        await viewer.zoomTo(existingTileset);
        toast("该倾斜摄影已经加载，已为你定位到模型");
      } else toast("该倾斜摄影已经加载，保留当前视角");
      return;
    }
    tilesetSourceIds.delete(sourceKey);
  }

  setStatus("正在连接 3D Tiles…");
  const options = tilesetOptions();
  const resource = assetId ? await IonResource.fromAssetId(assetId) : url;
  const quality = selectedTilesQuality();
  const highDetail = quality !== "balanced";
  let tileset: Cesium3DTileset | undefined;
  let importId = "";
  try {
    tileset = await Cesium3DTileset.fromUrl(resource, {
      maximumScreenSpaceError: Math.max(20, options.maximumScreenSpaceError),
      dynamicScreenSpaceError: !highDetail,
      foveatedScreenSpaceError: true,
      foveatedTimeDelay: 0.1,
      skipLevelOfDetail: true,
      preferLeaves: false,
      progressiveResolutionHeightFraction: 0.3,
      preloadFlightDestinations: false,
      cacheBytes: 384 * 1024 * 1024,
      maximumCacheOverflowBytes: 192 * 1024 * 1024,
      enableCollision: true,
    });
    configureTilesetQuality(tileset, true);
    viewer.scene.primitives.add(tileset);
    if (options.longitudeOffset || options.latitudeOffset || options.heightOffset) {
      const center = tileset.boundingSphere.center;
      const cartographic = viewer.scene.globe.ellipsoid.cartesianToCartographic(center);
      const surface = Cartesian3.fromRadians(cartographic.longitude, cartographic.latitude, cartographic.height);
      const offset = Cartesian3.fromRadians(cartographic.longitude + CesiumMath.toRadians(options.longitudeOffset), cartographic.latitude + CesiumMath.toRadians(options.latitudeOffset), cartographic.height + options.heightOffset);
      tileset.modelMatrix = Matrix4.fromTranslation(Cartesian3.subtract(offset, surface, new Cartesian3()));
    }
    const label = assetId ? `ion 资产 ${assetId}` : entry?.split(/[\\/]/).pop() || new URL(url, location.href).pathname.split("/").pop() || "倾斜摄影";
    importId = crypto.randomUUID();
    trackModelQuality(importId, label, tileset, true);
    setStatus(localFolderPath ? "正在保存完整倾斜摄影成果，请稍候…" : "正在保存倾斜摄影图层…");
    await projectLibrary!.save(importId, label, "3D Tiles", {
      url: assetId ? undefined : url, assetId, localPath: localFolderPath, tiles: options, quality,
      matrix: Matrix4.toArray(tileset.modelMatrix),
    }, {}, localFolderPath ? { type: "tiles", path: localFolderPath } : undefined);
    addImport(label, "3D Tiles", tileset, importId);
    tilesetSourceIds.set(sourceKey, importId);
    if (canLocate()) await viewer.zoomTo(tileset);
    toast("倾斜摄影模型已加载");
  } catch (error) {
    if (importId && tileset) disposeModelQuality(importId, tileset);
    if (importId) {
      const failedImport = imports.find((item) => item.id === importId);
      if (failedImport) removeImport(failedImport);
      else if (tileset && !tileset.isDestroyed()) viewer.scene.primitives.remove(tileset);
    } else if (tileset && !tileset.isDestroyed()) {
      viewer.scene.primitives.remove(tileset);
    }
    throw error;
  }
}

$("#loadCcFolder").addEventListener("click", async () => {
  const folderPath = value("#ccFolderPath").trim().replace(/^['\"]|['\"]$/g, "");
  if (!folderPath) return toast("请粘贴 CC 的 Data 文件夹或生产目录完整路径", true);
  if (tilesLoadBusy) return toast("倾斜摄影正在加载，请稍候");
  setTilesLoadBusy(true);
  const canLocate = reserveImportCamera();
  try {
    await projectLibrary?.catalogueReady;
    const result = await mountLocalTiles(folderPath);
    await createAndLoadTileset(result.url, 0, canLocate, folderPath, result.entry);
  } catch (error) { toast(error instanceof Error ? error.message : "CC 目录检测失败", true); }
  finally { setTilesLoadBusy(false); setStatus("Cesium 已就绪"); }
});

$("#loadTiles").addEventListener("click", async () => {
  if (tilesLoadBusy) return toast("倾斜摄影正在加载，请稍候");
  setTilesLoadBusy(true);
  const canLocate = reserveImportCamera();
  try {
    await projectLibrary?.catalogueReady;
    let url = value("#tilesUrl").trim();
    const assetId = numeric("#ionAssetId");
    let folderPath: string | undefined;
    let entry: string | undefined;
    // Local mount URLs live in server memory. Re-mount from the saved folder
    // whenever the user loads them, so a Vite restart cannot leave a stale URL.
    if (!assetId && /\/__local_tiles\/files\//.test(url)) {
      folderPath = value("#ccFolderPath").trim().replace(/^['\"]|['\"]$/g, "");
      if (!folderPath) throw new Error("本地目录挂载已失效，请重新填写 CC 目录路径");
      const result = await mountLocalTiles(folderPath);
      url = result.url;
      entry = result.entry;
    }
    await createAndLoadTileset(url, assetId, canLocate, folderPath, entry);
  } catch (error) { toast(`加载失败：${error instanceof Error ? error.message : String(error)}`, true); }
  finally { setTilesLoadBusy(false); setStatus("Cesium 已就绪"); }
});

let gisImport: AbortController | undefined;
const cancelGis = $<HTMLButtonElement>("#cancelGis");
cancelGis.addEventListener('click', () => { gisImport?.abort(); cancelGis.disabled = true; });
$("#loadGis").addEventListener("click", async () => {
  if (gisImport) return;
  if (!selectedGis) return toast("请先选择 GIS 文件", true);
  const gisFile = selectedGis;
  const extension = gisFile.name.split(".").pop()?.toLowerCase();
  const owner = gisImport = new AbortController();
  const loadButton = $<HTMLButtonElement>('#loadGis');
  loadButton.disabled = true; cancelGis.hidden = false; cancelGis.disabled = false;
  const canLocate = reserveImportCamera();
  const context = getSceneLibraryContextKey();
  let dataSource: GeoJsonDataSource | KmlDataSource | CzmlDataSource | undefined, published = false;
  try {
    await projectLibrary?.catalogueReady;
    owner.signal.throwIfAborted();
    if (context !== getSceneLibraryContextKey()) throw new Error('项目或账号已变化，请重新选择 GIS 文件。');
    setStatus("正在读取 GIS 数据…");
    if (extension === "kml" || extension === "kmz") dataSource = await KmlDataSource.load(gisFile, { camera: viewer.scene.camera, canvas: viewer.scene.canvas, clampToGround: true });
    else if (extension === "czml") dataSource = await CzmlDataSource.load(JSON.parse(await gisFile.text()));
    else dataSource = await GeoJsonDataSource.load(JSON.parse(await gisFile.text()), { clampToGround: true, stroke: Color.fromCssColorString("#f9d65c"), fill: Color.fromCssColorString("#f9d65c").withAlpha(0.25), strokeWidth: 3 });
    owner.signal.throwIfAborted();
    if (context !== getSceneLibraryContextKey()) throw new Error('项目或账号已变化，请重新选择 GIS 文件。');
    // Saving is durable. Only the uncommitted parser result is cancellable.
    cancelGis.hidden = true;
    const id = crypto.randomUUID();
    await projectLibrary!.save(id, gisFile.name, "GIS", {}, { source: { name: gisFile.name, blob: gisFile } });
    if (context !== getSceneLibraryContextKey()) throw new Error('GIS 已保存，项目或账号已变化，请在原工程重新载入。');
    dataSource.show = false;
    await viewer.dataSources.add(dataSource);
    if (context !== getSceneLibraryContextKey()) throw new Error('GIS 已保存，账号变化后已取消场景加载。');
    const importId = addImport(gisFile.name, "GIS", dataSource, id);
    published = true;
    const item = imports.find(candidate => candidate.id === id);
    if (item) applyImportDisplay(item);
    void cacheGisBoundingSphere(importId, dataSource);
    if (canLocate() && item && isImportDisplayed(item)) await viewer.flyTo(dataSource);
    toast("GIS 数据已加载");
  } catch (error) {
    if (owner.signal.aborted) toast('已取消 GIS 加载');
    else toast(`GIS 加载失败：${error instanceof Error ? error.message : String(error)}`, true);
  } finally {
    gisImport = undefined;
    loadButton.disabled = false; cancelGis.hidden = true;
    setStatus("Cesium 已就绪");
    if (dataSource && !published) {
      const candidate = dataSource as { destroy?: () => void; isDestroyed?: () => boolean };
      if (!viewer.dataSources.remove(dataSource, true) && candidate.destroy && !candidate.isDestroyed?.()) candidate.destroy();
    }
  }
});

$("#clearAll").addEventListener("click", async () => {
  await projectLibrary?.catalogueReady;
  await projectLibrary?.clear();
});
$("#homeView").addEventListener("click", () => {
  videoModelOverlay?.setPanelActive(false);
  viewer.camera.flyTo({
  destination: Cartesian3.fromDegrees(105, 35, 18_000_000),
  orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 },
  });
});

const pointer = new ScreenSpaceEventHandler(viewer.scene.canvas);
const coordinateStatus = $("#coords");
const cursorCoordinates = new CursorCoordinates({
  sample: screen => {
    const ray = viewer.camera.getPickRay(new Cartesian2(screen.x, screen.y));
    const point = ray && viewer.scene.globe.pick(ray, viewer.scene);
    if (!point) return;
    const position = viewer.scene.globe.ellipsoid.cartesianToCartographic(point);
    return `经度 ${CesiumMath.toDegrees(position.longitude).toFixed(6)} · 纬度 ${CesiumMath.toDegrees(position.latitude).toFixed(6)} · 高程 ${position.height.toFixed(1)}m`;
  },
  publish: text => { coordinateStatus.textContent = text; },
});
pointer.setInputAction((movement: { endPosition: Cartesian2 }) => cursorCoordinates.move(movement.endPosition), ScreenSpaceEventType.MOUSE_MOVE);
const removeCoordinateMoveStart = viewer.camera.moveStart.addEventListener(() => cursorCoordinates.setCameraMoving(true));
const removeCoordinateMoveEnd = viewer.camera.moveEnd.addEventListener(() => cursorCoordinates.setCameraMoving(false));
onPageDispose(() => { cursorCoordinates.dispose(); removeCoordinateMoveStart(); removeCoordinateMoveEnd(); pointer.destroy(); });

async function ensureManagementWorkspace(): Promise<ManagementWorkspace> {
    safetyWorkspaceLoading ??= import("./safetyWorkspace").then(({ SafetyWorkspace }) => {
      safetyWorkspace = new SafetyWorkspace({
        workbenchOnly: true,
        viewer, host: $("#safetyWorkspaceHost"), ready: () => projectLibrary!.catalogueReady,
        getImports: () => imports.map(item => ({ ...item, visible: isImportDisplayed(item) })),
        getModelQualityStates, subscribeModelQuality,
        getVideoDiagnostics: () => { const diagnostics = videoArFusion.getDiagnostics(); return { ...diagnostics, media: { ...diagnostics.media, recordId: projectLibrary?.activeVideoRecordId || null } }; },
        setVideoTextureQuality: mode => videoArFusion.setTextureQuality(mode),
        setModelProjectionPreview: enabled => videoArFusion.setModelPreviewActive(enabled),
        setVideoProjectionFps: fps => videoArFusion.setProjectionFps(fps),
        captureVideoTexture: () => { const evidence = videoArFusion.captureTextureEvidence(); if (!evidence) throw new Error("请暂停视频并等待当前帧上传后再导出"); return evidence; },
        resetVideoPerformance: () => videoArFusion.resetPerformanceMetrics(),
        invalidateVideoProjection: reason => videoArFusion.invalidateProjection(reason),
        setLayerVisible: (id, visible) => {
          const item = imports.find(record => record.id === id);
          if (item) setImportVisibility(item, visible, { silent: true });
        },
        setVideoPanelActive: active => { if (active) videoModelOverlay?.setPanelActive(false); videoArFusion.setPanelActive(active); },
        getPlaybackSource: () => ({ ...videoArFusion.getSharedPlaybackSource(), recordId: projectLibrary!.activeVideoRecordId }),
        syncVideoPlayback: () => videoArFusion.synchronizeSharedPlayback(),
        clearVideoSource: () => { videoModelOverlay?.clear(); videoArFusion.clear(); },
        loadVideoSource: async recordId => {
          if (projectLibrary!.records.get(recordId)?.settings.video?.mode === "cc-overlay") throw new Error("这是 CC 空三融合录像，请在“视频 AR”中打开并选择工程对象");
          await projectLibrary!.restore(recordId);
          if (projectLibrary!.activeVideoRecordId !== recordId) throw new Error("视频来源未能加载，请重试");
        },
        prepareOpen: () => {
          temporaryWorks?.close();
          videoModelOverlay?.setPanelActive(false);
          digitalTwinOverview.close();
          electronicSandTable?.stopTour();
          sandTablePresentation?.deactivate();
          sandTableFacilities?.deactivate();
          viewer.camera.cancelFlight();
          const resumes: Array<() => void> = [];
          const restore = () => {
            for (const resume of resumes.splice(0).reverse()) {
              try { resume(); } catch (error) { console.warn("[Safety dashboard] Interaction restore failed", error); }
            }
          };
          try {
            resumes.push(modelEditor.suspendInteractions());
            const resumeMarkup = markupTools?.suspendInteractions();
            if (resumeMarkup) resumes.push(resumeMarkup);
          } catch (error) { restore(); throw error; }
          return restore;
        },
        restoreWorkbench: () => document.querySelector<HTMLButtonElement>(".tab.active")?.click(),
        openVideoSettings: () => document.querySelector<HTMLButtonElement>('.tab[data-tab="videoar"]')?.click(),
      });
      if (import.meta.env.DEV) Object.assign(window, { __safetyWorkspace: safetyWorkspace });
      return safetyWorkspace;
    }).catch(error => { safetyWorkspaceLoading = undefined; throw error; });
    const sceneWorkspace = await safetyWorkspaceLoading;
    managementWorkspaceLoading ??= import("./managementWorkspace").then(({ ManagementWorkspace }) => {
      managementWorkspace = new ManagementWorkspace(sceneWorkspace, $("#safetyWorkspaceHost"), {
        workbenchOnly: true,
        canLeaveWorkbench: () => canLeaveWorkbench(),
        onOpenFunctionCenter: id => functionCenters?.openCenter(id),
        panelHost: $("#workbenchEditorHost"), onDisplayManager: () => setWorkbenchDock("display"),
        onDisplayMount: host => { sceneDisplayPanel?.mount(host ?? $("#workbenchDisplayHost")); scheduleSceneDisplay(); },
        onChange: () => {
          const key = getPhotogrammetryContextKey();
          if (workbenchModelEditScope !== key) {
            if (workbenchModelEditScope !== undefined && !modelPlacementSaving) modelLoadController?.abort();
            workbenchModelEditScope = key;
            if (modelEditor.getSelected()) modelEditor.endEditing();
            modelAppearancePanel.close();
            renderLayerDirectory();
          }
          gaussianSplats?.syncContext();
          renderWorkbenchMachinery();
        },
        onPanelChange: setWorkbenchMachineryPanelOpen,
        canSelectSceneObject: () => !scenePresentation?.isOpen && !modelPlacementPending && !modelLoadBusy && !videoModelOverlay?.active && !photogrammetryEditor?.isOpen && !engineeringComponents?.isPicking && !undergroundPipelines?.isPicking
          && (document.querySelector<HTMLButtonElement>('#markupCancelDrawing')?.disabled ?? true),
        getSceneResources: () => imports.filter(isImportAllowed).map(layer => ({ id: layer.id, name: layer.name, kind: layer.kind, visible: isImportDisplayed(layer) })),
        pickMachineryPosition: pixel => pickMachinerySurface(viewer, pixel, imports.flatMap(item => {
          if (item.kind !== '3D Tiles' && item.kind !== 'Model') return [];
          return [{ kind: item.kind === '3D Tiles' ? 'photogrammetry' as const : 'model' as const,
            resource: item.resource as Cesium3DTileset | Model, visible: isImportDisplayed(item) }];
        })),
        pickPosition: pixel => {
          // Imported engineering meshes are primitives; transient entity overlays must
          // not become a ground position, including a previously rendered depth frame.
          const sources = Array.from({ length: viewer.dataSources.length }, (_, i) => viewer.dataSources.get(i));
          const visibility = sources.map(source => source.show), entitiesVisible = viewer.entities.show;
          try {
            for (const source of sources) source.show = false;
            viewer.entities.show = false; viewer.render();
            const picked = viewer.scene.pick(pixel);
            const imported = imports.find(item => isImportDisplayed(item) && (item.resource as {show:boolean}).show && (item.kind === '3D Tiles' || item.kind === 'Model') &&
              (picked?.primitive === item.resource || picked?.primitive?.tileset === item.resource || picked?.tileset === item.resource));
            if (!imported || !viewer.scene.pickPositionSupported) return undefined;
            const point = viewer.scene.pickPosition(pixel);
            if (!point || ![point.x, point.y, point.z].every(Number.isFinite)) return undefined;
            const position = Cartographic.fromCartesian(point);
            return { longitude: CesiumMath.toDegrees(position.longitude), latitude: CesiumMath.toDegrees(position.latitude), height: position.height, source: 'model' as const };
          } finally {
            sources.forEach((source, index) => { source.show = visibility[index]; });
            viewer.entities.show = entitiesVisible; viewer.scene.requestRender();
          }
        },
      });
      void managementWorkspace.ready.then(() => {
        // Finishing the initial lookup also establishes the scope on a signed-out desktop.
        recordingContextPending = false;
        gaussianSplats?.syncContext();
        scenePresentation?.setRecordingContext(getSceneLibraryContextKey());
        focusPresentationView();
      });
      if (import.meta.env.DEV) Object.assign(window, { __managementWorkspace: managementWorkspace });
      return managementWorkspace;
    }).catch(error => { managementWorkspaceLoading = undefined; throw error; });
    return managementWorkspaceLoading;
}

let workbenchModelEditScope: string | undefined;
let resumeWorkbenchMachineryInteractions: (() => void) | undefined;
function setWorkbenchMachineryPanelOpen(open: boolean): void {
  if (open) setWorkbenchDock("editor");
  if (!open) {
    resumeWorkbenchMachineryInteractions?.(); resumeWorkbenchMachineryInteractions = undefined;
    document.body.classList.remove('workbench-machinery-open'); return;
  }
  if (resumeWorkbenchMachineryInteractions) return;
  const cancelMarkup = document.querySelector<HTMLButtonElement>('#markupCancelDrawing');
  if (cancelMarkup && !cancelMarkup.disabled) throw new Error('请先完成或取消当前标绘，再打开施工机械。');
  surfaceEdits?.close();
  engineeringComponents?.close();
  digitalTwinOverview.close(); electronicSandTable?.stopTour();
  sandTablePresentation?.deactivate(); sandTableFacilities?.deactivate();
  videoModelOverlay?.setPanelActive(false);
  viewer.camera.cancelFlight(); videoArFusion.setPanelActive(false);
  const restores: Array<() => void> = [];
  try { restores.push(modelEditor.suspendInteractions()); }
  catch (error) { for (const restore of restores.reverse()) restore(); throw error; }
  resumeWorkbenchMachineryInteractions = () => { for (const restore of restores.reverse()) restore(); };
  document.body.classList.add('workbench-machinery-open');
}

function renderWorkbenchMachinery(): void {
  liveCameraDisplay?.syncContext();
  liveCameraSetup?.syncContext();
  // Observe every permission/context notification, including revoke then grant
  // back to the same values, so an older asynchronous restore stays obsolete.
  const key = getSceneLibraryContextKey();
  scenePresentation?.setRecordingContext(key, recordingContextPending);
  getPhotogrammetryContextKey();
  photogrammetryEditor?.refreshValidity();
  // Session changes must also revoke paused AR copies before another frame renders.
  if (!isLibraryRecordAllowed({ kind: "Drone Video" })) videoModelOverlay?.setPanelActive(false);
  videoModelOverlay?.refreshResources();
  projectLibrary?.render();
  scheduleSceneDisplay();
}

function setWorkbenchDock(mode: 'display' | 'editor'): void {
  document.getElementById('workbenchDisplayHost')!.hidden = mode !== 'display';
  document.getElementById('workbenchEditorHost')!.hidden = mode !== 'editor';
  document.querySelectorAll<HTMLButtonElement>('[data-dock]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.dock === mode)));
  if (mode === 'display') scheduleSceneDisplay();
}

function publishScenePresentation(): void {
  const snapshot = managementWorkspace?.ui.getSnapshot();
  const projectName = snapshot?.projects.find(project => project.id === snapshot.projectId)?.name ?? '当前工程';
  scenePresentation?.setSnapshot({ contextKey: getSceneLibraryContextKey(), recordingContextPending,
    projectName, items: scenePresentationItems, view: presentationView,
    overrides: presentationOverrides(presentationView, sceneDisplayOverrides, scenePresentationItems),
    ready: scenePresentationReady, error: scenePresentationError || projectLibrary?.loadError || undefined });
}

function liveCameraAccess() {
  const snapshot = managementWorkspace?.ui.getSnapshot();
  if (snapshot?.projectId !== 'safety:project' || !snapshot.session.permissions.includes('media')
    || !managementWorkspace?.getWorkbenchLayerAccess().media
    || snapshot.members?.find(member => member.id === snapshot.session.userId)?.taskIds !== undefined) return null;
  return { projectId: snapshot.projectId, actorId: snapshot.session.userId, canEdit: snapshot.session.permissions.includes('resource') };
}

async function readyForCameraAccount(): Promise<void> {
  const workspace = await ensureManagementWorkspace();
  await workspace.ready;
  if (!workspace.ui.getSnapshot()) await workspace.refreshMachineryContext();
}

function applyPresentationView(view: PresentationView | undefined): void {
  presentationView = view;
  undergroundPipelines?.setPresentationVisible(viewLayerVisible(view, 'pipelines'));
  managementWorkspace?.setMachineryPresentationVisible(viewLayerVisible(view, 'machinery'));
  for (const layer of imports) if (layer.kind === 'Model' || layer.kind === '3D Tiles') applyImportDisplay(layer);
  viewer.scene.requestRender();
  publishScenePresentation();
}

function clearPresentationView(): void {
  pendingPresentationView = undefined;
  presentationContext = undefined;
  if (!presentationView) return;
  applyPresentationView(undefined);
  projectLibrary?.endPresentationCamera();
}

function presentationDataReady(view: PresentationView): boolean {
  return scenePresentationReady && !recordingContextPending && (view !== 'overview' || sceneModelsReady);
}
function focusPresentationView(): void {
  const view = pendingPresentationView;
  if (!view || !presentationDataReady(view) || !scenePresentation?.isOpen || viewer.scene.mode === SceneMode.MORPHING) return;
  if (presentationContext && presentationContext !== getSceneLibraryContextKey()) { clearPresentationView(); return; }
  presentationContext = getSceneLibraryContextKey();
  projectLibrary?.beginPresentationCamera();
  viewer.camera.cancelFlight();
  if (view !== presentationView) applyPresentationView(view);
  if (view === 'pipelines' && undergroundPipelines?.loadingPlans) return;
  pendingPresentationView = undefined;

  let bounds: BoundingSphere | undefined;
  if (view === 'pipelines') bounds = combinedSceneBounds(undergroundPipelines?.getPresentationBounds() ?? []);
  else if (view === 'machinery') bounds = combinedSceneBounds(managementWorkspace?.getMachineryPresentationBounds() ?? []);
  else bounds = visibleImportBounds(true);
  if (!bounds) {
    const target = { pipelines: '已载入的地下管线', machinery: '已布置的机械', overview: '已载入的倾斜摄影或结构模型' }[view];
    toast(`已切换图层，当前没有可定位的${target}。`);
    return;
  }
  viewer.camera.flyToBoundingSphere(bounds, {
    duration: .85, offset: new HeadingPitchRange(viewer.camera.heading, CesiumMath.toRadians(view === 'machinery' ? -28 : -42), Math.max(25, bounds.radius * 4)),
  });
}

function selectPresentationView(view: PresentationView): void {
  if (!scenePresentation?.isOpen) return;
  liveCameraDisplay?.close();
  if (managementWorkspace?.getWorkbenchSceneContext().actorId) presentationContext = getSceneLibraryContextKey();
  pendingPresentationView = view;
  if (!presentationDataReady(view)) {
    toast('正在恢复工程资料，完成后将切换到所选视角。');
    return;
  }
  focusPresentationView();
}

function openPresentationAction(action: ScenePresentationAction): void {
  liveCameraDisplay?.close();
  pendingPresentationView = undefined;
  if (action === 'home') { document.getElementById('homeView')?.click(); return; }
  scenePresentation?.close(false);
  if (action === 'import') {
    const active = document.querySelector<HTMLButtonElement>('.tab.active')?.dataset.tab;
    const target = active && ['cad', 'models', 'tiles', 'gis'].includes(active) ? active : 'cad';
    if (openExistingEditor(target)) {
      functionCenters?.openCenter('data');
      document.querySelector<HTMLInputElement>(`.panel[data-panel="${target}"] input[type="file"]`)?.focus();
    }
  } else if (action === 'display') {
    openCenterAction('display');
    document.querySelector<HTMLButtonElement>('[data-dock="display"]')?.focus();
  } else if (action !== 'workbench') {
    functionCenters?.openCenter(action);
    document.querySelector<HTMLElement>(`.function-center[data-center="${action}"] > summary`)?.focus();
  }
}

function canLeaveWorkbench(target?: string): boolean {
  if (photogrammetryEditor?.busy) { toast('摄影位置正在保存，请完成后再切换。', true); return false; }
  if (target !== 'underground-pipelines' && undergroundPipelines && !undergroundPipelines.canLeave()) return false;
  if (target !== 'gaussian-splats' && gaussianSplats && !gaussianSplats.canLeave()) return false;
  const allowed = prepareWorkbenchLeave(target, {
    modelBusy: modelLoadBusy || modelPlacementPending || modelPlacementSaving,
    markupPicking: markupTools?.hasActiveInteraction ?? false,
    closeTemporaryWorks: () => temporaryWorks?.close() ?? true,
    notify: message => toast(message, true),
  });
  if (allowed) { if (target !== 'underground-pipelines') undergroundPipelines?.leave(); if (target !== 'gaussian-splats') gaussianSplats?.leave(); surfaceEdits?.close(); engineeringComponents?.close(); photogrammetryEditor?.cancel(); }
  return allowed;
}

/** Directory shortcuts select the original editor only after its navigation succeeds. */
function openExistingEditor(tab: string): boolean {
  const navigation = workbenchNavigationGeneration;
  if (managementWorkspace?.isOpen) {
    if (!managementWorkspace.openEngineeringTool(tab)) return false;
  } else document.querySelector<HTMLButtonElement>(`.tab[data-tab="${tab}"]`)?.click();
  return workbenchNavigationGeneration !== navigation && !managementWorkspace?.isOpen
    && document.querySelector<HTMLButtonElement>('.tab.active')?.dataset.tab === tab;
}

function openCenterAction(action: FunctionCenterAction): boolean {
  if (action === 'display' || action === 'model-objects') {
    ++workbenchNavigationGeneration;
    if (managementWorkspace?.isOpen) managementWorkspace.openDisplayManager();
    else setWorkbenchDock('display');
    sceneDisplayPanel?.setSearch(action === 'model-objects' ? '工程模型' : '');
    return true;
  }
  if (managementWorkspace && !managementWorkspace.prepareWorkbenchNavigation()) return false;
  ++workbenchNavigationGeneration;
  setWorkbenchDock('editor');
  const library = document.querySelector<HTMLDetailsElement>('.saved-library')!;
  library.open = true; library.scrollIntoView({ block: 'start' });
  library.querySelector('summary')?.focus();
  return true;
}
function scheduleSceneDisplay(): void {
  getSceneLibraryContextKey();
  modelContactOcclusion?.synchronize();
  engineeringComponents?.synchronize();
  if (!sceneDisplayReady) return;
  // Release the old project's new effects immediately, before the display-list rAF.
  const state = managementWorkspace?.getWorkbenchSceneContext();
  const files = managementWorkspace?.getWorkbenchLayerAccess().files;
  surfaceEdits?.setContext(state?.canView && files && state.projectId ? JSON.stringify([state.projectId, state.actorId ?? null]) : null, Boolean(state?.canEdit && files));
  undergroundPipelines?.synchronize();
  if (sceneDisplayFrame) return;
  sceneDisplayFrame = requestAnimationFrame(() => { sceneDisplayFrame = 0; if (sceneDisplayReady) syncSceneDisplay(); });
}
function syncSceneDisplay(): void {
  modelContactOcclusion?.synchronize();
  engineeringComponents?.synchronize();
  if (!sceneDisplayPanel) return;
  const state = managementWorkspace?.getWorkbenchMachineryState();
  const items: ScenePresentationItem[] = [];
  const context = JSON.stringify([state?.projectId, state?.actorId]);
  const localRemoval = (action: {remove: () => void | Promise<void>; detail: string} | undefined) => {
    if (!action || (state && !state.canEdit)) return undefined;
    return { detail: action.detail, removalDescription: action.detail, remove: async () => {
      const current = managementWorkspace?.getWorkbenchMachineryState();
      if (context !== JSON.stringify([current?.projectId, current?.actorId]) || (current && !current.canEdit)) throw new Error('项目或账号权限已变化，请刷新后再删除');
      await action.remove(); syncSceneDisplay();
    } };
  };
  const access = managementWorkspace?.getWorkbenchLayerAccess();
  undergroundPipelines?.synchronize();
  for (const plan of undergroundPipelines?.getDisplayItems() ?? []) {
    items.push({ id: `pipeline:${plan.id}`, name: plan.name, category: '地下管线', detail: plan.detail,
      visible: plan.visible, visibilityAvailable: plan.available, locate: () => undergroundPipelines?.locatePlan(plan.id),
      edit: state?.canEdit && access?.files ? () => { if (openExistingEditor('underground-pipelines')) undergroundPipelines?.editPlan(plan.id); } : undefined,
      removalConfirmedByHost: true,
      remove: state?.canEdit && access?.files ? () => undergroundPipelines?.removePlan(plan.id) ?? false : undefined,
    });
  }
  for (const splat of gaussianSplats?.getDisplayItems() ?? []) {
    items.push({
      id: `gaussian-splat:${splat.id}`, name: splat.name, category: '高斯泼溅', detail: splat.detail,
      visible: splat.visible, visibilityAvailable: true,
      locate: splat.available ? () => gaussianSplats?.locateRecord(splat.id) : undefined,
      editLabel: '调整位置',
      edit: splat.canEdit && splat.available ? () => { if (openExistingEditor('gaussian-splats')) gaussianSplats?.editRecord(splat.id); } : undefined,
      removalConfirmedByHost: true,
      remove: splat.canEdit ? () => gaussianSplats?.removeRecord(splat.id) ?? false : undefined,
    });
  }
  surfaceEdits?.setContext(state?.canView && access?.files && state.projectId ? JSON.stringify([state.projectId, state.actorId ?? null]) : null, Boolean(state?.canEdit && access?.files));
  for (const plan of surfaceEdits?.getDisplayItems() ?? []) {
    items.push({ id: `surface-edit:${plan.id}`, name: plan.name, category: "地表编辑", detail: plan.typeName, visible: plan.visible,
      locate: () => surfaceEdits?.locatePlan(plan.id), edit: () => { if (finishPhotogrammetryPreview()) surfaceEdits?.editPlan(plan.id); },
      removalConfirmedByHost: true,
      remove: state?.canEdit && access?.files ? async () => {
        const current = managementWorkspace?.getWorkbenchMachineryState();
        if (context !== JSON.stringify([current?.projectId, current?.actorId]) || !current?.canEdit || !managementWorkspace?.getWorkbenchLayerAccess().files)
          throw new Error('项目或账号权限已变化，请重新选择地表方案。');
        return surfaceEdits?.removePlan(plan.id) ?? false;
      } : undefined,
    });
  }
  void temporaryWorks?.setProject(state?.canView && access?.files && state.projectId ? state.projectId : null, { force: true });
  for (const plan of temporaryWorks?.getDisplayItems() ?? []) {
    items.push({ id: `temporary-works:${plan.id}`, name: plan.name, category: "临建规划", detail: plan.typeName, visible: plan.visible,
      removalConfirmedByHost: true,
      locate: () => temporaryWorks?.locatePlan(plan.id),
      remove: state?.canEdit && access?.files ? async () => {
        const current = managementWorkspace?.getWorkbenchMachineryState();
        if (context !== JSON.stringify([current?.projectId, current?.actorId]) || !current?.canEdit || !managementWorkspace?.getWorkbenchLayerAccess().files)
          throw new Error("项目或账号权限已变化，请重新选择临建设施。");
        return temporaryWorks?.removePlan(plan.id) ?? false;
      } : undefined,
      edit: () => {
        if (openExistingEditor('temporary-works')) temporaryWorks?.editPlan(plan.id);
      },
    });
  }
  const layerTypes = { 'CAD': 'CAD 图纸', '3D Tiles': '实景模型', 'GIS': 'GIS 数据', 'Model': '工程模型', 'Drone Video': '无人机视频' };
  for (const layer of imports.filter(isImportAllowed)) items.push({ id: `layer:${layer.id}`, name: layer.name, category: layerTypes[layer.kind], visible: layer.visible,
    removalKind: 'delete', removalConfirmedByHost: true,
    removalDescription: '删除已保存资料、平台文件副本和场景对象；电脑上的原始文件不受影响。',
    detail: layer.kind === '3D Tiles' ? modelQualityTrackers.get(layer.id)?.getState().label : undefined,
    locate: () => { locateImport(layer); },
    remove: async () => {
      const deleted = await deleteImportedResource(layer);
      if (deleted) syncSceneDisplay();
      return deleted;
    },
    editLabel: layer.kind === 'Model' || layer.kind === '3D Tiles' ? '调整位置' : undefined,
    appearance: layer.kind === 'Model' && canEditModel() ? () => { if (openExistingEditor('models')) openModelAppearance(layer); } : undefined,
    occlusion: layer.kind === 'Model' && modelContactOcclusion ? () => modelContactOcclusion?.toggle(layer.id) : undefined,
    occlusionState: layer.kind === 'Model' ? modelContactOcclusion?.getState(layer.id) : undefined,
    edit: layer.kind === 'Model' && canEditModel() ? () => { if (openExistingEditor('models')) beginModelEditing(layer); }
      : layer.kind === '3D Tiles' && canEditPhotogrammetry() ? () => { if (openExistingEditor('tiles')) beginPhotogrammetryEditing(layer); } : undefined });
  if (isLibraryRecordAllowed({ kind: 'CAD' })) for (const load of cadLoads.values()) items.push({
    id: `layer:${load.id}`, name: load.name, category: 'CAD 图纸', visible: load.visible,
    detail: load.status, cancel: load.signal.aborted ? undefined : async () => { cadLoads.get(load.id)?.cancel(); await load.settled; },
  });
  for (const { record, machinery } of state?.resources ?? []) {
    const removal = managementWorkspace?.getDisplayObjectRemoval('machine', record.id);
    items.push({ ...removal, removalDescription: removal?.detail, id: `machine:${record.id}`, name: record.name, category: '施工机械', visible: machinery?.visible !== false, visibilityAvailable: !!machinery,
      detail: `${machinery ? `已布置 · ${{ crane: '吊机', pile: '桩机', excavator: '挖机' }[machinery.assetId]}` : record.machinery ? '配置待检查，请重新保存机械参数' : '尚未布置，请配置并保存位置与尺寸'} · 识别号：${record.equipmentCode || '待补充'}`,
      locate: machinery ? async () => { await managementWorkspace?.locateWorkbenchMachinery(record.id); } : undefined,
      startFallDemo: machinery ? onChange => managementWorkspace?.startPresentationFallDemo(record.id, onChange) : undefined,
      edit: async () => { if (managementWorkspace?.isOpen) { await managementWorkspace.editFieldObject('machine', record.id); return; } requestedMachineryRecord = record.id; document.querySelector<HTMLButtonElement>('.tab[data-tab="machinery"]')?.click(); } });
  }
  const categories: Record<string,string> = { personnel: '防护人员', responsibility: '防护责任区', workArea: '人员工作区', limit: '铁路安全限界', envelope: '机械倾覆范围', machineWorkRange: '机械工作范围', machineActivity: '机械活动范围', constructionZone: '施工分类区域' };
  for (const object of managementWorkspace?.getWorkbenchDisplayObjects() ?? []) items.push({ ...managementWorkspace?.getDisplayObjectRemoval(object.kind, object.id), id: object.key, name: object.name, category: categories[object.kind] ?? object.kind, visible: true,
    locate: async () => { await managementWorkspace?.locateRailDisplayObject(object.id); },
    edit: async () => { if (managementWorkspace?.isOpen) { await managementWorkspace.editFieldObject(object.kind, object.id); return; } requestedRailDisplayObject = { kind: object.kind, id: object.id }; document.querySelector<HTMLButtonElement>('.tab[data-tab="rail-safety"]')?.click(); } });
  for (const object of managementWorkspace?.isOpen && !state?.canView ? [] : markupTools?.getDisplayItems() ?? []) items.push({ ...localRemoval(markupTools?.getDisplayObjectRemoval(object.id)), id: `markup:${object.id}`, name: object.name, category: '标绘对象', visible: object.defaultVisible,
    edit: () => { markupTools?.assertCanSelectDisplayObject(object.id); if (openExistingEditor('markup')) markupTools?.selectDisplayObject(object.id); } });
  scenePresentationItems = items;
  sceneDisplayPanel.setContext(state?.projectId ?? 'workbench-local', state?.actorId, items);
  if (presentationContext && presentationContext !== getSceneLibraryContextKey()) clearPresentationView();
  if (pendingPresentationView && !presentationContext && state?.actorId) presentationContext = getSceneLibraryContextKey();
  if (pendingPresentationView) focusPresentationView();
  publishScenePresentation();
  for (const layer of imports) applyImportDisplay(layer);
  applyPendingCadDisplay();
}
function applySceneDisplay(overrides: Record<string,boolean>, labelsVisible: boolean, change?: { ids: readonly string[]; labelsChanged?: boolean }): void {
  const previousOverrides = sceneDisplayOverrides;
  sceneDisplayOverrides = overrides;
  publishScenePresentation();
  // A loaded CAD already owns its GPU batches. A directory toggle only needs
  // their collection show flag; unrelated editors/renderers must not refresh.
  // Context, restore, permission and AR transitions retain the full path below.
  const changed = change?.ids.length ? new Set(change.ids) : undefined;
  // Preference limits can also evict an older override. Restore every affected
  // owner when any added, changed or removed key lies outside this CAD action.
  if (change && changed && !change.labelsChanged && !videoModelOverlay?.active
    && [...Object.keys(previousOverrides), ...Object.keys(overrides)].every(key => changed.has(key)
      || Object.hasOwn(previousOverrides, key) && Object.hasOwn(overrides, key) && previousOverrides[key] === overrides[key])
    && change.ids.every(key => {
    if (!key.startsWith('layer:')) return false;
    const id = key.slice(6);
    return imports.some(layer => layer.id === id && layer.kind === 'CAD') || !!cadLoads.get(id);
  })) {
    for (const layer of imports) if (changed.has(`layer:${layer.id}`)) applyImportDisplay(layer);
    applyPendingCadDisplay();
    viewer.scene.requestRender();
    return;
  }
  for (const plan of undergroundPipelines?.getDisplayItems() ?? []) undergroundPipelines?.setPlanVisible(plan.id, overrides[`pipeline:${plan.id}`] ?? plan.visible);
  if (typeof gaussianSplats !== 'undefined') gaussianSplats?.applyVisibility(overrides);
  for (const plan of surfaceEdits?.getDisplayItems() ?? []) surfaceEdits?.setPlanVisible(plan.id, overrides[`surface-edit:${plan.id}`] ?? plan.visible);
  applyPendingCadDisplay();
  for (const plan of temporaryWorks?.getDisplayItems() ?? []) {
    temporaryWorks?.setPlanVisible(plan.id, !videoModelOverlay?.active && (overrides[`temporary-works:${plan.id}`] ?? plan.visible));
  }
  if (videoModelOverlay?.active) {
    videoModelOverlay.refreshResources();
    for (const layer of imports) applyImportDisplay(layer);
    return;
  }
  for (const layer of imports) applyImportDisplay(layer);
  const markups: Record<string,boolean> = Object.create(null);
  for (const [key, visible] of Object.entries(overrides)) if (key.startsWith('markup:')) markups[key.slice(7)] = visible;
  markupTools?.setDisplayVisibility(markups, labelsVisible);
  temporaryWorks?.refresh();
  managementWorkspace?.setWorkbenchDisplayVisibility(overrides, labelsVisible);
  viewer.scene.requestRender();
}
function applyPendingCadDisplay(): void {
  for (const load of cadLoads.values()) {
    load.visible = sceneDisplayOverrides[`layer:${load.id}`] ?? load.visible;
    if (load.resource && !load.resource.isDestroyed?.()) load.resource.show = !load.signal.aborted && !videoModelOverlay?.active
      && isLibraryRecordAllowed({ kind: 'CAD' }) && load.visible;
  }
}
function isImportAllowed(layer: ImportRecord): boolean {
  const access = managementWorkspace?.getWorkbenchLayerAccess();
  return !access || (layer.kind === 'CAD' || layer.kind === 'GIS' ? access.files : access.models);
}
function isLibraryRecordAllowed(record: Pick<LibraryRecord, "kind">): boolean {
  const access = managementWorkspace?.getWorkbenchLayerAccess();
  if (!access) return true;
  return record.kind === "Drone Video" ? access.media : record.kind === "CAD" || record.kind === "GIS" ? access.files : access.models;
}
function getSceneLibraryContextKey(): string {
  const state = managementWorkspace?.getWorkbenchSceneContext?.() ?? managementWorkspace?.getWorkbenchMachineryState();
  const access = managementWorkspace?.getWorkbenchLayerAccess();
  const fingerprint = JSON.stringify([state?.projectId ?? null, state?.actorId ?? null, state?.canView ?? null,
    access?.models ?? null, access?.files ?? null, access?.media ?? null, managementWorkspace?.getTaskScopeKey?.() ?? null]);
  if (fingerprint !== sceneLibraryContextFingerprint) {
    sceneLibraryContextFingerprint = fingerprint; sceneLibraryContextRevision++;
  }
  return `${sceneLibraryContextRevision}:${fingerprint}`;
}
function getPhotogrammetryContextKey(): string {
  const fingerprint = JSON.stringify([getSceneLibraryContextKey(), managementWorkspace?.canEditSceneLibraryModels() ?? null,
    managementWorkspace?.ui?.getSnapshot()?.session.permissions.includes('admin') ?? null]);
  if (fingerprint !== photogrammetryContextFingerprint) { photogrammetryContextFingerprint = fingerprint; photogrammetryContextRevision++; }
  return `${photogrammetryContextRevision}:${fingerprint}`;
}
function isImportDisplayed(layer: ImportRecord): boolean {
  const themed = layer.kind === 'Model' ? viewLayerVisible(presentationView, 'structure')
    : layer.kind === '3D Tiles' ? viewLayerVisible(presentationView, 'photography') : undefined;
  return isImportAllowed(layer) && (themed ?? sceneDisplayOverrides[`layer:${layer.id}`] ?? layer.visible);
}
function applyImportDisplay(layer: ImportRecord): void {
  const resource = layer.resource as {show:boolean;isDestroyed?:()=>boolean};
  if (resource.isDestroyed?.()) return;
  // AR owns display preferences, but never the account's access permissions.
  if (videoModelOverlay?.active && isImportAllowed(layer)) return;
  const visible = isImportDisplayed(layer);
  if (!visible && photogrammetryEditor?.activeId === layer.id) { photogrammetryEditContext = undefined; photogrammetryEditor.refreshValidity(); }
  if (resource.show === visible) return;
  resource.show = visible;
  if (layer.kind === '3D Tiles') { modelQualityTrackers.get(layer.id)?.invalidateView(); videoArFusion.invalidateProjection('display-preference-changed'); }
  if (!visible && layer.kind === 'Model' && modelEditor.getSelected()?.id === layer.id) modelEditor.endEditing();
  if (!visible && modelAppearancePanel.activeId === layer.id) modelAppearancePanel.close();
}


async function openWorkbenchAccount(): Promise<void> {
  try {
    if (!canLeaveWorkbench()) return;
    const workspace = await ensureManagementWorkspace();
    await workspace.openWorkbenchAccount();
  } catch (error) { toast(`账号与项目权限打开失败：${error instanceof Error ? error.message : String(error)}`, true); }
}
$('#openWorkbenchMachinery').addEventListener('click', () => document.querySelector<HTMLButtonElement>('.tab[data-tab="machinery"]')?.click());
$('#reopenRailSafety').addEventListener('click', () => document.querySelector<HTMLButtonElement>('.tab[data-tab="rail-safety"]')?.click());
$('#machineryAccountEntry').addEventListener('click', () => void openWorkbenchAccount());
// The display dock and business editors share one right-hand column; switching never closes a draft.
const libraryDetails = document.querySelector<HTMLElement>('.saved-library')!;
const libraryActions = document.createElement('div'); libraryActions.className = 'workbench-library-actions';
libraryActions.append(document.getElementById('clearAll')!, document.getElementById('openMarkupWorkspace')!);
libraryDetails.append(libraryActions);
document.querySelector('.workbench-parameters .panel-scroll')!.append(libraryDetails);
sceneDisplayPanel = new SceneDisplayPanel($('#workbenchDisplayHost'), { onApply: applySceneDisplay, onError: message => toast(String(message), true) });
sceneDisplayReady = true;
document.querySelectorAll<HTMLButtonElement>('[data-dock]').forEach(button => button.addEventListener('click', () => setWorkbenchDock(button.dataset.dock as 'display' | 'editor')));
// Existing visual switches also write the single personal display state.
document.getElementById('markupList')?.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-action="visibility"]');
  const id = button?.closest<HTMLElement>('[data-markup-id]')?.dataset.markupId;
  const item = id && markupTools?.getDisplayItems().find(item => item.id === id);
  if (!button || !item) return;
  event.preventDefault(); event.stopImmediatePropagation(); sceneDisplayPanel?.setVisibility([`markup:${item.id}`], !item.visible);
}, true);
markupTools?.subscribeOverview(scheduleSceneDisplay);
installWorkbenchCategories();
functionCenters = installFunctionCenters(document.querySelector<HTMLElement>('.app-header > .tabs')!, {
  onAction: openCenterAction,
  onError: error => toast(error instanceof Error ? error.message : String(error), true),
});
let restorePresentationWorkbench: (() => void) | undefined;
scenePresentation = new ScenePresentation(document.getElementById('app')!, {
  beforeOpen: () => {
    if (managementWorkspace?.isOpen || document.body.classList.contains('safety-workspace-open')) return false;
    if (!canLeaveWorkbench() || (managementWorkspace && !managementWorkspace.prepareWorkbenchNavigation())) return false;
    ++workbenchNavigationGeneration;
    liveCameraSetup?.close();
    const previousTab = document.querySelector<HTMLButtonElement>('.tab.active');
    const previousDock = document.getElementById('workbenchDisplayHost')!.hidden ? 'editor' : 'display';
    restorePresentationWorkbench = () => {
      if (!previousTab?.isConnected || viewer.isDestroyed()) return;
      const tab = previousTab.dataset.tab;
      if (managementWorkspace && (tab === 'machinery' || tab === 'rail-safety')) {
        const navigation = ++workbenchNavigationGeneration;
        const isCurrent = () => navigation === workbenchNavigationGeneration && !scenePresentation?.isOpen && !viewer.isDestroyed();
        const restored = tab === 'machinery'
          ? managementWorkspace.openWorkbenchMachinery(undefined, isCurrent)
          : managementWorkspace.openWorkbenchRailSafety(isCurrent);
        setWorkbenchDock(previousDock);
        // Panel-open callbacks also select the editor; restore the dock after the async open.
        void restored.then(() => { if (isCurrent()) setWorkbenchDock(previousDock); })
          .catch(error => { if (isCurrent()) toast(`返回工作台失败：${error instanceof Error ? error.message : String(error)}`, true); });
        return;
      }
      // Restore through the original navigation lifecycle, including AR and sand-table panels.
      previousTab.click();
      setWorkbenchDock(previousDock);
    };
    digitalTwinOverview.close();
    modelEditor.endEditing(); modelAppearancePanel.close();
    videoModelOverlay?.setPanelActive(false); videoArFusion.setPanelActive(false);
    electronicSandTable?.stopTour(); sandTablePresentation?.deactivate(); sandTableFacilities?.deactivate();
    document.querySelector<HTMLButtonElement>('.function-centers-close')?.click();
    return true;
  },
  onAction: openPresentationAction,
  onView: selectPresentationView,
  onBasemapChange: changePresentationBasemap,
  onOpenChange: open => {
    if (!open) { liveCameraDisplay?.close(); clearPresentationView(); }
    setPresentationBasemapOpen(open);
    if (!open) { const restore = restorePresentationWorkbench; restorePresentationWorkbench = undefined; restore?.(); }
    requestAnimationFrame(() => { if (!viewer.isDestroyed()) { viewer.resize(); viewer.scene.requestRender(); } });
  },
  onError: message => toast(message, true),
});
// A deferred camera request must yield to a map gesture or an explicit object locate.
const presentationNavigationEvents = new AbortController();
bindRecordingArNavigation(document.querySelector<HTMLAnchorElement>('.app-header a[href="/ar-v2.html"]')!,
  () => scenePresentation?.hasActiveScreenCapture ?? false, presentationNavigationEvents.signal);
let liveOwnsLibraryCamera = false;
const liveNavigation = new LiveCameraNavigation(viewer, {
  begin: () => {
    liveOwnsLibraryCamera = !presentationView;
    if (liveOwnsLibraryCamera) projectLibrary?.beginPresentationCamera();
  },
  end: () => {
    if (liveOwnsLibraryCamera) projectLibrary?.endPresentationCamera();
    liveOwnsLibraryCamera = false;
  },
});
liveCameraDisplay = new LiveCameraDisplay(scenePresentation.root, viewer, {
  ready: async () => { await Promise.all([projectLibrary!.catalogueReady, readyForCameraAccount()]); }, access: liveCameraAccess,
  beginCamera: () => liveNavigation.enter(),
  endCamera: () => liveNavigation.leave(),
  configure: id => {
    scenePresentation?.close(false);
    requestedCameraSetupId = id;
    try { if (openExistingEditor('live-cameras')) functionCenters?.openCenter('inspection'); }
    finally { requestedCameraSetupId = undefined; }
  },
});
scenePresentation.root.querySelector('[data-sp-live]')!.addEventListener('click', () => {
  scenePresentation?.closeFallDemo();
  if (liveCameraDisplay?.isOpen) { liveCameraDisplay.close(); return; }
  pendingPresentationView = undefined;
  void liveCameraDisplay?.open();
}, { signal: presentationNavigationEvents.signal });
window.addEventListener('pagehide', () => { liveCameraDisplay?.close(); scenePresentation?.closeFallDemo(); }, { signal: presentationNavigationEvents.signal });
const cancelPendingView = () => { pendingPresentationView = undefined; liveCameraDisplay?.cancelPending(); };
// morphStart precedes Cesium's coordinate-system change. Let the requested
// map mode start from the workbench camera, then recapture it in the new mode.
const stopPresentationMorphStart = viewer.scene.morphStart.addEventListener(() => {
  scenePresentation?.closeFallDemo();
  if (liveNavigation.isChangingMode) return;
  liveNavigation.onExternalMorphStart();
  liveCameraDisplay?.close();
  if (!presentationView) return;
  projectLibrary?.endPresentationCamera();
  pendingPresentationView ??= presentationView;
});
const stopPresentationMorphComplete = viewer.scene.morphComplete.addEventListener(() => {
  if (!liveNavigation.isChangingMode) focusPresentationView();
});
onPageDispose(() => { stopPresentationMorphStart(); stopPresentationMorphComplete(); });
for (const event of ['pointerdown', 'wheel', 'keydown']) {
  viewer.canvas.addEventListener(event, cancelPendingView, { passive: true, signal: presentationNavigationEvents.signal });
}
scenePresentation.root.addEventListener('click', event => {
  if ((event.target as Element).closest('[data-sp-object], [data-sp-fall]')) { liveCameraDisplay?.close(); cancelPendingView(); }
}, { capture: true, signal: presentationNavigationEvents.signal });
onPageDispose(() => { presentationNavigationEvents.abort(); liveCameraDisplay?.dispose(); liveCameraSetup?.close(); });
const presentationEntry = document.createElement('button');
presentationEntry.type = 'button'; presentationEntry.id = 'openScenePresentation';
presentationEntry.className = 'function-center-action presentation-entry';
presentationEntry.innerHTML = `${workbenchIcon('display')}<span>展示大屏</span>`;
presentationEntry.addEventListener('click', () => { publishScenePresentation(); scenePresentation?.open(); });
document.getElementById('returnScenePresentation')!.addEventListener('click', () => { publishScenePresentation(); scenePresentation?.open(); });
document.querySelector('.function-centers-search')!.after(presentationEntry);
const accountEntry = document.createElement('button');
accountEntry.type = 'button'; accountEntry.id = 'openWorkbenchAccount';
accountEntry.className = 'function-center-action workbench-account-entry';
accountEntry.innerHTML = `${workbenchIcon('settings')}<span>账号与项目权限</span>`;
accountEntry.addEventListener('click', () => void openWorkbenchAccount());
presentationEntry.after(accountEntry);
onPageDispose(() => accountEntry.remove());
onPageDispose(() => { restorePresentationWorkbench = undefined; scenePresentation?.dispose(); scenePresentation = undefined; presentationEntry.remove(); });
onPageDispose(() => functionCenters?.dispose());
onPageDispose(() => { sceneDisplayReady = false; cancelAnimationFrame(sceneDisplayFrame); sceneDisplayFrame = 0; sceneDisplayPanel?.dispose(); });
scheduleSceneDisplay();
const sceneLibraryStartup = projectLibrary.start();
void projectLibrary.catalogueReady.then(() => {
  if (viewer.isDestroyed()) return;
  scenePresentationReady = true;
  focusPresentationView();
  publishScenePresentation();
});
// Show the presentation immediately; large model restores continue in the original background flow.
if (startOnDisplay && !scenePresentation.open()) setBasemap(activeBasemapKey);
void projectLibrary.sceneReady.then(() => {
  if (viewer.isDestroyed()) return;
  sceneModelsReady = true;
  focusPresentationView();
});
void sceneLibraryStartup.then(() => {
  if (viewer.isDestroyed()) return;
  gaussianSplats?.resumeRestore();
  focusPresentationView();
  publishScenePresentation();
  renderLayers(); viewer.scene.requestRender();
  void ensureManagementWorkspace().then(() => renderWorkbenchMachinery()).catch(error => { const list = document.getElementById('workbenchMachineryObjects'); if (list) list.textContent = '施工机械初始化失败：' + (error instanceof Error ? error.message : String(error)); });
}).catch(error => {
  pendingPresentationView = undefined;
  gaussianSplats?.resumeRestore();
  scenePresentationError = `场景资料读取失败：${error instanceof Error ? error.message : String(error)}`;
  publishScenePresentation();
  toast(scenePresentationError, true);
});
$("#basemap").addEventListener("change", () => projectLibrary?.saveView());

$("#videoArClear").textContent = "关闭回放";
$("#videoArClear").title = "关闭当前回放，已保存资料仍保留；永久删除请使用本机资料库";

