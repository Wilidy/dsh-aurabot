export function serviceNotice(service) {
  if (!service?.serviceState || service.configError) return null
  switch (service.serviceState) {
    case 'failed':
      return service.running
        ? { tone: 'err', text: '服务检测失败。' + (service.serviceError || service.error || '') }
        : null
    case 'inactive':
      return { tone: 'warn', text: '存储驱动已启动，数据库服务尚未启用。' }
    case 'testing':
      return { tone: 'warn ab-service-testing', text: '正在检测服务…' }
    case 'configured':
      return { tone: 'warn', text: '本地检查通过，尚未验证实际调用。' }
    case 'untested':
      return service.running
        ? { tone: 'warn', text: '插件已启用，等待首次调用或手动测试。' }
        : { tone: 'err', text: '插件已启用，尚未运行。' }
    default:
      return null
  }
}
