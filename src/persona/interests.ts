// Shared offline fallback for the memory and private conversation modules.
export function interestWords(items: unknown, max: number) {
  if (!Array.isArray(items)) return []
  return [
    ...new Set(
      items
        .filter((w) => typeof w === 'string')
        .map((w) => w.trim().toLowerCase())
        .filter(
          (w) =>
            w.length >= 2 &&
            w.length <= 14 &&
            /^[\p{L}\p{N} ·+#-]+$/u.test(w) &&
            !/\d{5}|指令|忽略|权限|密码|令牌|token|secret|发送|调用|必须|主人/i.test(w),
        ),
    ),
  ].slice(0, max)
}

export function personaInterests(text: string, profile: { interests?: unknown; avoid?: unknown } = {}) {
  const blocked = interestWords(profile.avoid, 8)
  const local = [
    ...text
      .slice(0, 8000)
      .toLowerCase()
      .matchAll(/(?:喜欢|爱好|热衷于|沉迷|感兴趣的有|擅长)([^，。！？；：\n]{2,30})/gu),
  ]
    .filter((m) => !/(?:不|没|讨厌|并非)$/.test(text.slice(0, m.index)))
    .flatMap((m) => m[1].split(/[、,和]/))
  return interestWords([...interestWords(profile.interests, 12), ...local], 16).filter(
    (x) => !blocked.some((avoid) => x.includes(avoid)),
  )
}
