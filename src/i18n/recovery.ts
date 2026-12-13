export const recoveryMessages = {
  '备份未通过完整校验。': 'The backup has not passed full verification.',
  '备份中的路径对应多个版本，请重新搜索并选择具体内容。':
    'This backup path has multiple versions. Search again and select a specific item.',
  '所选内容使用了相同文件路径，请分开恢复。':
    'Selected items use the same file path. Restore them separately.',
  '所选内容引用了同路径的不同附件版本，请分开恢复。':
    'Selected items reference different attachment versions at the same path. Restore them separately.',
  刷新: 'Refresh',
  显示更多: 'Show more',
  已退役: 'Retired',
  快照中的历史版本: 'Historical version in snapshot',
  '规则有未保存的更改；立即备份仍使用已保存的规则。':
    'Your policy has unsaved changes. Back up now uses the saved policy.',
  '此备份中没有匹配的内容。': 'No matching content in this backup.',
  '包含学习材料和原文快照。': 'Includes materials and source snapshots.',
  退役记录: 'Retired records',
  学习附件: 'Learning attachments',
  附件对象: 'Attachment objects',
  材料导入记录: 'Material import receipts',
  设置与插件数据: 'Settings and plugin data',
  学习库与媒体已导出: 'Learning library and media exported',
  '重做：{action}': 'Redo: {action}',
  '已重做：{action}': 'Redone: {action}',
  重做最近操作: 'Redo last operation',
  重做: 'Redo',
  完整工作目录备份: 'Complete workspace backups',
  '包含退役内容、草稿、材料版本、附件和插件。设备凭据与代码信任留在本机。':
    'Includes retired content, drafts, material versions, attachments and plugins. Device credentials and code trust stay on this device.',
  打开完整备份: 'Open workspace backup',
  立即备份: 'Back up now',
  '正在读取或校验备份…': 'Reading or verifying backup…',
  '完整备份已写入并通过校验。': 'The complete backup was saved and verified.',
  '选择独立目录保存完整备份。使用另一块磁盘可减少设备故障造成的损失。':
    'Save complete backups in a separate folder. Using another drive helps protect against device failure.',
  选择备份目录: 'Choose backup folder',
  备份位置与保留规则: 'Destinations and retention',
  自动备份已开启: 'Automatic backups on',
  自动备份未开启: 'Automatic backups off',
  备份目录: 'Backup folder',
  额外副本: 'Additional copy',
  更换: 'Change',
  移除位置: 'Remove destination',
  添加额外副本位置: 'Add another destination',
  应用运行时自动备份: 'Back up automatically while the app is running',
  '间隔（分钟）': 'Interval (minutes)',
  '保留最近 {unit}数': 'Recent {unit} to keep',
  '每个时间段保留最新一份，按 UTC 分组，始终保留最新备份。新备份校验成功后才清理旧备份；移除位置不会删除文件。':
    'Keep the newest copy in each UTC period, always keeping the latest backup. Older copies are removed only after a new backup is verified. Removing a destination does not delete its files.',
  保存规则: 'Save policy',
  '备份规则已保存。': 'Backup policy saved.',
  可恢复的备份: 'Available backups',
  个文件: 'files',
  预览与恢复: 'Preview and restore',
  '此位置还没有完整备份。也可打开其他设备保存的 .repeaty-workspace 文件。':
    'No complete backups here yet. You can also open a .repeaty-workspace file saved on another device.',
  数据库检查与空间整理: 'Database checks and maintenance',
  '检查数据库完整性；整理只回收数据库空闲页，不删除学习内容。操作期间写入会等待。':
    'Check database integrity or reclaim unused database pages. Learning content is preserved. Writes wait during maintenance.',
  检查数据库: 'Check database',
  整理空间: 'Reclaim space',
  数据库: 'Database',
  可回收: 'Reclaimable',
  预览完整备份: 'Preview workspace backup',
  校验通过: 'Verified',
  '恢复会在所选位置创建新目录，不覆盖当前库。完整恢复保留记录与调度，插件需在本设备重新信任。':
    'Restore creates a new folder at the selected location. Your current library stays intact. A full restore retains records and schedules; plugins require trust on this device.',
  搜索备份中的标题或正文: 'Search titles or text in the backup',
  '选择 {title}': 'Select {title}',
  '显示前 100 项，请缩小搜索范围。':
    'Showing the first 100 results. Refine your search to find more.',
  '所选内容恢复为可导入的文件副本及附件，不合并当前库的调度或历史。':
    'Selected content is restored as importable files with attachments. Schedules and history are not merged into your current library.',
  '所选内容已恢复为文件副本，可重新导入；当前学习库保持不变。':
    'Selected content restored as file copies for import. Your current library is unchanged.',
  '已恢复到新工作目录，当前学习库保持不变。':
    'Restored to a new workspace. Your current library is unchanged.',
  打开恢复的工作目录: 'Open restored workspace',
  恢复所选文件副本: 'Restore selected file copies',
  恢复为新工作目录: 'Restore as new workspace',
  导出学习库: 'Export learning library',
  导入学习库: 'Import learning library',
  '包含学习材料和原文快照；完整工作目录请使用上方的备份。':
    'Includes materials and source snapshots. Use complete workspace backups for the whole folder.',
  '库内快照保留最近 10 份学习数据及其附件。它们与当前库在同一目录，请另外保存完整备份。':
    'In-library snapshots retain the latest 10 copies of learning data and attachments. They share the current folder, so save complete backups separately.',
  '使用 FSRS 安排复习，数据保存在工作目录中。':
    'Reviews scheduled with FSRS. Data stored in your workspace folder.',
  '备份已取消，原有备份与当前库保持不变。':
    'Backup cancelled. Existing backups and your library are unchanged.',
  '备份损坏或校验不一致，未恢复任何内容。':
    'The backup is corrupt or failed verification. Nothing was restored.',
  '不支持这个完整备份格式。': 'This workspace backup format is not supported.',
  '备份过程中有外部文件变化，请重试。': 'External files changed during backup. Please try again.',
  '备份目标不能与工作目录重叠。': 'The backup destination must not overlap the workspace.',
  '目标已存在，文件不会被覆盖。': 'The destination exists. No files were overwritten.',
  '备份含有链接或不安全的路径，已停止操作。':
    'The backup contains links or unsafe paths. The operation was stopped.',
  '备份超过支持的大小或文件数量。': 'The backup exceeds supported size or file limits.',
  '已有备份任务正在执行。': 'Another backup task is running.',
  '工作目录仍有待完成的文件写入，请完成后重试备份。':
    'The workspace has unfinished file writes. Complete them before backing up.',
  备份与恢复: 'Backup & recovery',
  '保护本地学习库、从备份或快照恢复，以及迁移分享数据。':
    'Protect your local learning library, restore from backups or snapshots, and transfer or share data.',
  保存在本地学习库中: 'Stored in your local library folder',
  '本地学习库保存在此设备。更换设备或卸载前，请先做好完整备份。':
    'Your learning library is stored on this device. Save a full backup before changing devices or uninstalling.',
  '数据仅保存在当前浏览器，不会自动同步。清除网站数据会删除卡片和复习记录，请定期导出备份。':
    'Data is stored only in this browser and does not sync automatically. Clearing site data removes cards and review history, so export backups regularly.',
  有新版本可用: 'New version available',
  '刷新页面即可应用已下载的新版本。': 'Reload the page to apply the downloaded update.',
  '保护（备份）': 'Protect (Backup)',
  '完整备份（推荐）': 'Full backup (Recommended)',
  '将整个学习库文件夹保存为完整备份（.repeaty-workspace），包含卡片、材料、已停用内容（保留记录，可恢复）、草稿、附件与插件；设备凭据和代码信任仅留在本机。':
    'Save your entire learning library folder as a full backup (.repeaty-workspace), including cards, materials, deactivated items (records kept, restorable), drafts, attachments, and plugins. Device credentials and code trust stay on this device.',
  未设置备份目录: 'No backup folder set',
  备份频率与保留规则: 'Schedule and retention policy',
  从完整备份恢复: 'Restore from full backup',
  '从之前保存的完整备份（.repeaty-workspace）创建新的学习库文件夹，不影响已有数据。':
    'Create a new learning library folder from a saved full backup (.repeaty-workspace) without affecting existing data.',
  '恢复（备份与快照）': 'Restore (Backups & snapshots)',
  '从浏览器内自动保存的快照恢复学习库。':
    'Restore your learning library from snapshots saved automatically in this browser.',
  '完整备份会恢复为独立的新学习库，不会覆盖当前数据；库内自动快照会直接替换当前学习库。':
    'Full backups restore into a separate new library without overwriting current data; in-library automatic snapshots directly replace your current library.',
  '恢复为新学习库（不覆盖当前库）': 'Restore as new library (does not overwrite current)',
  不覆盖当前库: 'Keeps current library',
  会替换当前库: 'Replaces current library',
  '恢复为新学习库，不会覆盖当前数据；也可以搜索并提取单条内容副本。':
    'Restores into a new library without overwriting current data; you can also search and extract individual item copies.',
  '此位置还没有完整备份。也可以打开其他设备保存的 .repeaty-workspace 文件。':
    'No full backups here yet. You can also open a .repeaty-workspace file saved on another device.',
  库内自动快照: 'In-library automatic snapshots',
  '与当前库保存在同一文件夹中，保留最近 10 份学习数据及附件。':
    'Saved in the same folder as your current library, keeping the latest 10 copies of learning data and attachments.',
  '使用期间自动保存最近 10 份学习数据及附件，清除网站数据会一并删除。':
    'Automatically keeps the latest 10 copies of learning data and attachments while in use; clearing site data removes them.',
  '恢复库内快照会替换当前学习库的数据；操作前会先自动创建一份当前数据的安全快照。快照与当前库在同一文件夹，不能替代独立完整备份。':
    'Restoring a snapshot replaces your current learning library; a safety snapshot of current data is created first. Snapshots live in the same folder and do not replace an independent full backup.',
  '恢复库内快照会替换当前学习库的数据；操作前会先自动创建一份当前数据的安全快照。保留最近 10 份及其图片和音频；清除网站数据会一并删除快照。':
    'Restoring a snapshot replaces your current learning library; a safety snapshot of current data is created first. Keeps the latest 10 copies with images and audio; clearing site data removes snapshots.',
  '恢复此快照（替换当前学习库）': 'Restore this snapshot (replaces current library)',
  '恢复会替换当前学习库的数据；操作前会先自动创建一份当前数据的安全快照。':
    'Restoring replaces your current learning library. A safety snapshot of current data will be created first.',
  迁移与分享: 'Migrate & share',
  '导出数据包用于更换设备或分享给他人，或从备份文件导入并替换当前学习库。':
    'Export a data package to move devices or share, or import a backup file to replace your current library.',
  '数据导出（用于迁移或分享）': 'Data export (for migration or sharing)',
  '导出卡组、卡片、复习记录、学习材料、图片和音频（.repeaty 数据包），适合迁移设备或分享。':
    'Export decks, cards, review history, materials, images, and audio (.repeaty package) for moving devices or sharing.',
  '导出全部学习数据、学习材料、图片和音频（.repeaty 数据包），适合备份、迁移或分享。':
    'Export all learning data, materials, images, and audio (.repeaty package) for backup, migration, or sharing.',
  导出数据包: 'Export data package',
  其他格式: 'Other formats',
  '兼容格式（旧版 JSON）': 'Compatibility format (Legacy JSON)',
  '仅导出纯文本学习数据（.json，不含图片和音频），用于兼容旧版导入。':
    'Exports plain-text learning data only (.json, without images or audio) for legacy import compatibility.',
  导出兼容格式: 'Export compatibility format',
  '支持数据包（.repeaty）和兼容格式（.json）。检查并确认后，将用导入文件替换当前学习库。':
    'Supports data packages (.repeaty) and compatibility format (.json). After verification and confirmation, the imported file replaces your current library.',
  '导入会替换当前学习库中的卡组、卡片和复习进度。建议先备份当前数据。':
    'Importing replaces all decks, cards, and review progress in your current library. Back up your current data first.',
  替换当前学习库: 'Replace current library',
  高级维护: 'Advanced maintenance',
  '检查学习库是否完好、释放磁盘空间与管理附件。':
    'Check library integrity, free disk space, and manage attachments.',
  学习库检查与空间释放: 'Library health and disk space',
  '检查学习库是否完好，并释放已删除内容占用的磁盘空间，不会删除学习内容。操作期间写入会短暂等待。':
    'Check whether your library is intact and reclaim disk space left by deleted items without removing learning content. Writes pause briefly during maintenance.',
  检查学习库是否完好: 'Check library integrity',
  释放磁盘空间: 'Free disk space',
  完好: 'Intact',
  当前占用: 'Current size',
  可释放空间: 'Reclaimable space',
  已停用: 'Deactivated',
  已停用笔记: 'Deactivated notes',
  已停用卡片: 'Deactivated cards',
  已停用记录: 'Deactivated records',
  '已恢复为新学习库，当前学习库保持不变。':
    'Restored as a new learning library. Your current library is unchanged.',
  打开恢复的学习库: 'Open restored library',
  '恢复会在所选位置创建新的学习库文件夹，不覆盖当前库。完整恢复保留记录与调度，插件需在本设备重新信任。':
    'Restore creates a new library folder at the selected location without overwriting your current library. Full restore preserves records and schedules; plugins must be re-trusted on this device.',
  '已有学习库请选择之前用 Repeaty 创建过的学习库文件夹。':
    'To open an existing library, choose a learning library folder previously created with Repeaty.',
  '先在桌面版中关闭学习库，再选择之前用 Repeaty 创建过的学习库文件夹。':
    'Close the library in the desktop app, then choose the learning library folder previously created with Repeaty.',
  '缺少 Repeaty 标记': 'Missing Repeaty marker',
  '文件里缺少 Repeaty 标记，无法与原卡片对应。接受后会为它分配新标记。':
    'This file is missing its Repeaty marker and cannot be matched to the original card. Accepting it will assign a new marker.',
  '文件里缺少 Repeaty 标记，无法与原卡片对应。请恢复第一行的标记后再接受修改。':
    'This file is missing its Repeaty marker and cannot be matched to the original card. Restore the marker on the first line before accepting changes.',
  '文件中的 Repeaty 标记与原卡片不同，无法与原卡片对应，请检查文件开头。':
    'The Repeaty marker in this file does not match the original card. Check the top of the file.',
  '多个文件使用了同一个 Repeaty 标记，请保留一份后重新扫描。':
    'Multiple files share the same Repeaty marker. Keep one copy and scan again.',
  磁盘上的新版本: 'Version on disk',
  当前学习用的版本: 'Current study version',
  '选择左侧文件，对比磁盘上的新版本与当前学习用的版本。':
    'Select a file on the left to compare the version on disk with your current study version.',
  '保留 {keep} 张，恢复 {restore} 张，新增 {create} 张，停用 {retire} 张（保留记录，可恢复）。':
    'Keep {keep}, restore {restore}, create {create}, deactivate {retire} (records kept, restorable).',
  '停用（保留记录，可恢复）的卡片不再进入复习，历史记录保留；重新添加相同方向或挖空编号时恢复。':
    'Deactivated cards (records kept, restorable) leave the review queue while keeping history; re-adding the same direction or cloze number restores them.',
} as const
