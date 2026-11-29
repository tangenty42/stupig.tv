import { MyBadge } from '#components'

export function render_user_toast_line(before: string, username: string, after: string, key?: string) {
  return (
    <div key={key} class="break-words">
      {before}
      <MyBadge outlined type="info" class="mx-1 max-w-full [overflow-wrap:anywhere]">{username}</MyBadge>
      {after}
    </div>
  )
}
