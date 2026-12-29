const saveErrorPrefix = '会话操作已生效，但无法保存模型设置，下次恢复可能使用原设置：'

export function isThreadModelSettingsSaveError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.startsWith(saveErrorPrefix)
}
