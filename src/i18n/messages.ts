// English is the source of truth; ZH must define the same keys (enforced by type).
const EN = {
  // Options — navigation / section titles
  navProviders: 'Providers',
  navModels: 'Models',
  navRouting: 'Routing',
  navTranslation: 'Translation',
  navPrompts: 'Prompts',
  navBackup: 'Backup',
  navCache: 'Cache',
  optionsTagline: 'Bring your own OpenAI- or Anthropic-compatible API. Keys stay on this device.',

  // Providers
  providersAdd: 'Add provider',
  providersEmptyTitle: 'No providers yet',
  providersEmptyBody:
    'A provider is one endpoint and API key. Add one, then add the models you want to run on it. Nothing leaves this device except requests to the endpoint you configure.',
  providersAddFirst: 'Add your first provider',
  confirmDeleteProvider: 'Delete this provider? This cannot be undone.',
  providerInUseHint: '{count} models use this provider. Delete or move them first.',
  mergeBannerText: '{count} providers duplicate another one exactly. Merge them into one?',
  mergeBannerAction: 'Merge duplicates',
  providersPresets: 'Presets',
  presetIndexTranslateHint:
    'Index-Translate is a free public API run by bilibili: no API key, no uptime guarantee, and the text you translate is sent to bilibili.',

  // Models
  modelsAdd: 'Add model',
  modelsEmptyTitle: 'No models yet',
  modelsEmptyBody:
    'A model picks one model name on one of your providers. Add several to switch models without retyping the endpoint.',
  modelsAddFirst: 'Add your first model',
  modelsNeedProviderTitle: 'Add a provider first',
  modelsNeedProviderBody: 'A model has to sit on a provider. Set up the endpoint and key first.',
  confirmDeleteModel: 'Delete this model? This cannot be undone.',
  modelNamePlaceholder: 'Untitled model',
  modelNameAria: 'Model name',
  fieldProvider: 'Provider',

  // Provider card
  providerNamePlaceholder: 'Untitled provider',
  providerNameAria: 'Provider name',
  providerUsing: 'Using',
  fieldBaseUrl: 'Base URL',
  baseUrlCleartextWarning:
    'Plain http to a remote host: your API key and the text you translate travel unencrypted. Use https unless this is a trusted local network.',
  fieldApiKey: 'API key',
  apiKeyHint: 'Stored only on this device.',
  fieldModel: 'Model',
  actionShow: 'Show',
  actionHide: 'Hide',
  actionFetchModels: 'Fetch models',
  actionFetching: 'Fetching…',
  modelsAvailable: '{count} models available — pick from the list.',
  modelsNone: 'No models returned. Enter the model name manually.',
  advanced: 'Advanced',
  fieldTemperature: 'Temperature',
  fieldMaxTokens: 'Max tokens',
  placeholderDefault: 'default',
  actionTestProvider: 'Test connection',
  actionTestModel: 'Test model',
  statusTesting: 'Testing…',
  statusConnected: 'Connected',
  actionDelete: 'Delete',

  // Routing
  routingGlobalDefault: 'Global default',
  routingGlobalHint: 'Used by any feature without its own override.',
  routingNone: '— none —',
  routingSelection: 'Selection translation',
  routingPage: 'Page translation',
  routingImage: 'Screenshot translation',
  routingSearch: 'Selection search',
  routingVideo: 'Video subtitles',
  routingUseGlobal: 'Use global default',
  routingUseSelection: 'Same as selection translation',

  // Translation (general settings)
  targetLanguage: 'Target language',
  genUiLang: 'Interface language',
  uiLangAuto: 'Automatic',
  genTrigger: 'Selection trigger',
  triggerIconLabel: 'Show an icon',
  triggerIconHint: 'Select text, then click the icon to translate.',
  triggerInstantLabel: 'Translate instantly',
  triggerInstantHint: 'Translate as soon as you select text — uses more tokens.',
  triggerShortcutLabel: 'Shortcut only',
  triggerShortcutHint: 'No icon; press the translate-selection shortcut instead.',
  genSelectionSearch: 'Show a search icon next to the selection icon',
  genSelectionSearchHint:
    'Your model searches the selected text and answers in the panel. Works with the "Show an icon" trigger only.',
  genDisableSites: 'Disable the selection icon on these sites',
  genVideoSites: 'Keep video subtitle translation on for these sites',
  genVideoSitesHint:
    'Added when you switch the subtitle button on over a video; remove a site to switch it back off.',
  actionAdd: 'Add',
  actionRemove: 'Remove',

  // Prompts
  promptDictLabel: 'Dictionary lookup',
  promptDictHint: 'Selection popup, for single words or short phrases (JSON dictionary output).',
  promptTextLabel: 'Selection translation',
  promptTextHint: 'Selection popup, for sentences and longer text.',
  promptSearchLabel: 'Selection search',
  promptSearchHint: 'Search icon next to the selection icon; the answer renders as Markdown.',
  promptBatchLabel: 'Full-page translation',
  promptBatchHint: 'Batched page segments — the prompt must keep every @@n@@ marker.',
  promptImageLabel: 'Screenshot translation',
  promptImageHint:
    'Vision prompt — the image is attached to the message; only {{targetLang}} is interpolated.',
  promptVideoLabel: 'Video subtitles',
  promptVideoHint: 'Batched subtitle cues — the prompt must keep every @@n@@ marker.',
  promptCustom: 'Custom',
  promptVars: 'Variables: {{text}}, {{targetLang}}',
  promptVarsImage: 'Variables: {{targetLang}}',
  promptReset: 'Reset to default',

  // Backup
  backupExport: 'Export',
  backupExportHint: 'Download your settings as a JSON file.',
  backupIncludeKeys: 'Include API keys',
  backupIncludeKeysHint: 'Off by default — the file would hold your keys in plain text.',
  backupExportBtn: 'Export settings',
  backupImport: 'Import',
  backupImportHint: 'Replace all settings from an exported file.',
  backupImportBtn: 'Import settings…',
  backupImportFailed: 'Import failed',

  // Cache
  cacheLabel: 'Translation cache',
  cacheStats: 'Selection: {selection} entries · Page: {page} entries',
  cacheClear: 'Clear cache',

  // Popup
  popupHintDefault:
    'Translate the whole page, type text to translate, or select text on any page for a quick translation.',
  popupHintTranslated:
    'This page is translated. Restore the original below, or select text for a quick translation.',
  popupAutoSite: 'Always translate',
  openSettings: 'Open settings',

  // Text translation (popup)
  textTranslate: 'Text translation',
  textBack: 'Back',
  textInputPlaceholder: 'Type or paste text to translate…',
  textTranslateAction: 'Translate',
  textShortcutHint: 'Ctrl/⌘ + Enter',

  // Selection panel
  panelDictionary: 'Dictionary',
  panelTranslation: 'Translation',
  panelSearch: 'Search',
  panelClose: 'Close',
  panelLookingUp: 'Looking up…',
  panelTranslating: 'Translating…',
  panelSearching: 'Searching…',
  panelEmptyResult: 'No content returned — try Retry.',
  panelRetry: 'Retry',
  panelCopy: 'Copy',
  iconTranslateSelection: 'Translate selection',
  iconSearchSelection: 'Search selection',

  // Page toolbar
  toolbarTranslating: 'Translating',
  toolbarTranslated: 'Translated',
  toolbarCancel: 'Cancel',
  toolbarBilingual: 'Bilingual',
  toolbarOnly: 'Only',
  toolbarDrag: 'Drag to move',
  toolbarModeTitle: 'Switch between bilingual and translation-only',
  toolbarRetryFailed: 'Retry {count} failed',

  // Video subtitles
  videoNoTrack: 'No subtitles found on this video',
  videoError: 'Subtitle translation failed',
  videoToggleOff: 'Translate subtitles',
  videoToggleOn: 'Subtitles: on',
  videoToggleWorking: 'Subtitles: starting…',
  videoToggleTitle: 'Switch subtitle translation on or off for this site',
  pageRetryHint: 'Click to retry',

  // Shared (popup buttons, context menu, commands)
  translatePage: 'Translate this page',
  translateSelection: 'Translate selection',
  restoreOriginal: 'Restore original',

  // Screenshot Translation
  imageCaptureHint: 'Drag to select the area to translate · Esc to cancel',
  imagePrivacyNotice: 'The selected area is sent only to the API endpoint you configured.',
  imagePrivacyGotIt: 'Got it',
  imageTranslate: 'Screenshot translation',
  imageWorkbenchEmpty: 'Paste, drop, or choose an image to translate.',
  imageUpload: 'Choose image',
  imageReselect: 'Select another area',
  imageNoVisionHint:
    'If this keeps failing, the model may not accept images — set a vision-capable model for Screenshot Translation in Routing.',
  imageOpenSettings: 'Open settings',

  // Permission onboarding (Firefox treats site access as optional — ADR-0005)
  permBannerText: 'Site access is off — translation cannot run on any page.',
  permBannerAction: 'Grant access',
  onboardingTitle: 'One step before you translate',
  onboardingWhy:
    'LLM Translate reads the text of the page you are viewing to translate it, and talks only to the LLM endpoint you configure. Firefox asks you to grant this site access explicitly.',
  onboardingGrant: 'Grant site access',
  onboardingGranted: 'All set! You can close this page.',
  onboardingNext: 'Next: add your LLM provider in Settings.',
  onboardingOpenSettings: 'Open Settings',
  onboardingManual:
    'Firefox dismissed the request. You can also enable it under about:addons → LLM Translate → Permissions.',
} as const;

export type MessageKey = keyof typeof EN;

const ZH: Record<MessageKey, string> = {
  navProviders: '接入点',
  navModels: '模型',
  navRouting: '路由',
  navTranslation: '翻译',
  navPrompts: '提示词',
  navBackup: '备份',
  navCache: '缓存',
  optionsTagline: '自带 OpenAI 兼容或 Anthropic 兼容 API,密钥只保存在本机。',

  providersAdd: '添加接入点',
  providersEmptyTitle: '还没有接入点',
  providersEmptyBody:
    '一个接入点就是一个接口地址加一把 API Key。先加一个,再在它上面添加要用的模型。除了发往你配置的接口,数据不会离开本机。',
  providersAddFirst: '添加第一个接入点',
  confirmDeleteProvider: '删除这个接入点?此操作不可撤销。',
  providerInUseHint: '还有 {count} 条模型配置在用这个接入点,请先删除或改绑。',
  mergeBannerText: '有 {count} 个接入点与其他条目完全重复,合并成一个?',
  mergeBannerAction: '合并重复项',
  providersPresets: '预设',
  presetIndexTranslateHint:
    'Index-Translate 是 bilibili 运营的免费公开 API:无需 API Key,不保证可用性,你翻译的文本会发送给 bilibili。',

  modelsAdd: '添加模型',
  modelsEmptyTitle: '还没有模型',
  modelsEmptyBody:
    '一条模型配置就是在某个接入点上选一个模型名。多加几条,换模型时就不用重填接口地址了。',
  modelsAddFirst: '添加第一个模型',
  modelsNeedProviderTitle: '请先添加接入点',
  modelsNeedProviderBody: '模型必须挂在某个接入点上,先把接口地址和 Key 配好。',
  confirmDeleteModel: '删除这条模型配置?此操作不可撤销。',
  modelNamePlaceholder: '未命名模型',
  modelNameAria: '模型名称',
  fieldProvider: '接入点',

  providerNamePlaceholder: '未命名接入点',
  providerNameAria: '接入点名称',
  providerUsing: '使用中',
  fieldBaseUrl: 'Base URL',
  baseUrlCleartextWarning:
    '这是指向远程主机的明文 http 地址,API Key 和要翻译的文字都会未加密传输。除非是可信的局域网,否则请改用 https。',
  fieldApiKey: 'API Key',
  apiKeyHint: '只保存在本机。',
  fieldModel: '模型',
  actionShow: '显示',
  actionHide: '隐藏',
  actionFetchModels: '获取模型',
  actionFetching: '获取中…',
  modelsAvailable: '有 {count} 个模型可选——从列表中选择。',
  modelsNone: '未返回模型,请手动填写模型名。',
  advanced: '高级',
  fieldTemperature: 'Temperature',
  fieldMaxTokens: 'Max tokens',
  placeholderDefault: '默认',
  actionTestProvider: '测试连接',
  actionTestModel: '测试模型',
  statusTesting: '测试中…',
  statusConnected: '已连接',
  actionDelete: '删除',

  routingGlobalDefault: '全局默认',
  routingGlobalHint: '所有未单独指定的功能都用它。',
  routingNone: '— 无 —',
  routingSelection: '划词翻译',
  routingPage: '全文翻译',
  routingImage: '截屏翻译',
  routingSearch: '划词搜索',
  routingVideo: '视频字幕',
  routingUseGlobal: '使用全局默认',
  routingUseSelection: '与划词翻译相同',

  targetLanguage: '目标语言',
  genUiLang: '界面语言',
  uiLangAuto: '自动',
  genTrigger: '划词触发方式',
  triggerIconLabel: '显示图标',
  triggerIconHint: '选中文字后点图标翻译。',
  triggerInstantLabel: '选中即翻',
  triggerInstantHint: '选中文字立即翻译——更费 token。',
  triggerShortcutLabel: '仅快捷键',
  triggerShortcutHint: '不显示图标,改用划词快捷键触发。',
  genSelectionSearch: '在划词图标旁显示搜索图标',
  genSelectionSearchHint:
    '由模型搜索选中的文字,结果显示在面板里。仅在触发方式为「显示图标」时生效。',
  genDisableSites: '在这些站点禁用划词图标',
  genVideoSites: '在这些站点保持开启视频字幕翻译',
  genVideoSitesHint: '在视频上打开字幕按钮时自动加入;移除站点即关闭。',
  actionAdd: '添加',
  actionRemove: '移除',

  promptDictLabel: '词典查询',
  promptDictHint: '划词浮层,用于单词或短语(词典式 JSON 输出)。',
  promptTextLabel: '划词翻译',
  promptTextHint: '划词浮层,用于句子和长文本。',
  promptSearchLabel: '划词搜索',
  promptSearchHint: '划词图标旁的搜索图标;回答按 Markdown 显示。',
  promptBatchLabel: '全文翻译',
  promptBatchHint: '整页分批翻译——提示词必须保留每个 @@n@@ 标记。',
  promptImageLabel: '截屏翻译',
  promptImageHint: '视觉提示词 —— 图片随消息附带,仅支持 {{targetLang}} 变量。',
  promptVideoLabel: '视频字幕',
  promptVideoHint: '字幕分批翻译——提示词必须保留每个 @@n@@ 标记。',
  promptCustom: '自定义',
  promptVars: '变量:{{text}}、{{targetLang}}',
  promptVarsImage: '变量:{{targetLang}}',
  promptReset: '恢复默认',

  backupExport: '导出',
  backupExportHint: '把设置导出为 JSON 文件。',
  backupIncludeKeys: '包含 API Key',
  backupIncludeKeysHint: '默认关闭——导出文件会明文包含你的密钥。',
  backupExportBtn: '导出设置',
  backupImport: '导入',
  backupImportHint: '从导出的文件替换全部设置。',
  backupImportBtn: '导入设置…',
  backupImportFailed: '导入失败',

  cacheLabel: '翻译缓存',
  cacheStats: '划词:{selection} 条 · 全文:{page} 条',
  cacheClear: '清空缓存',

  popupHintDefault: '翻译整页、输入文本翻译,或在任意页面选中文字快速翻译。',
  popupHintTranslated: '本页已翻译。可在下方还原原文,或选中文字快速翻译。',
  popupAutoSite: '始终翻译',
  openSettings: '打开设置',

  textTranslate: '文本翻译',
  textBack: '返回',
  textInputPlaceholder: '输入或粘贴要翻译的文本…',
  textTranslateAction: '翻译',
  textShortcutHint: 'Ctrl/⌘ + Enter',

  panelDictionary: '词典',
  panelTranslation: '翻译',
  panelSearch: '搜索',
  panelClose: '关闭',
  panelLookingUp: '查询中…',
  panelTranslating: '翻译中…',
  panelSearching: '搜索中…',
  panelEmptyResult: '未返回内容——请点击重试。',
  panelRetry: '重试',
  panelCopy: '复制',
  iconTranslateSelection: '翻译所选',
  iconSearchSelection: '搜索所选',

  toolbarTranslating: '翻译中',
  toolbarTranslated: '已翻译',
  toolbarCancel: '取消',
  toolbarBilingual: '双语',
  toolbarOnly: '仅译文',
  toolbarDrag: '拖动移动',
  toolbarModeTitle: '在双语和仅译文之间切换',
  toolbarRetryFailed: '重试 {count} 项失败',

  videoNoTrack: '这个视频没有找到字幕',
  videoError: '字幕翻译失败',
  videoToggleOff: '翻译字幕',
  videoToggleOn: '字幕翻译:开',
  videoToggleWorking: '字幕翻译:启动中…',
  videoToggleTitle: '为此站点打开或关闭字幕翻译',
  pageRetryHint: '点击重试',

  translatePage: '翻译此页',
  translateSelection: '翻译所选',
  restoreOriginal: '还原原文',

  // 截屏翻译
  imageCaptureHint: '拖拽框选要翻译的区域 · Esc 取消',
  imagePrivacyNotice: '框选区域仅会发送至你配置的 API 端点。',
  imagePrivacyGotIt: '知道了',
  imageTranslate: '截屏翻译',
  imageWorkbenchEmpty: '粘贴、拖入或选择一张图片进行翻译。',
  imageUpload: '选择图片',
  imageReselect: '重新框选',
  imageNoVisionHint:
    '若持续失败,可能是当前模型不支持图片输入 —— 请在「路由」中为截屏翻译指定支持视觉的模型。',
  imageOpenSettings: '打开设置',

  // Permission onboarding(Firefox 将站点访问视为可选权限 — ADR-0005)
  permBannerText: '站点访问权限未开启——翻译功能无法在任何页面工作。',
  permBannerAction: '立即授权',
  onboardingTitle: '开始翻译前,还差一步',
  onboardingWhy:
    'LLM Translate 需要读取你正在浏览的页面文本来完成翻译,并且只与你自己配置的 LLM 接口通信。Firefox 要求你显式授予这项站点访问权限。',
  onboardingGrant: '授予站点访问权限',
  onboardingGranted: '搞定!可以关闭此页了。',
  onboardingNext: '下一步:在设置中添加你的 LLM 接入点。',
  onboardingOpenSettings: '打开设置',
  onboardingManual:
    'Firefox 未完成授权。你也可以在 about:addons → LLM Translate → 权限 中手动开启。',
};

export const MESSAGES = { en: EN, zh: ZH } as const;
