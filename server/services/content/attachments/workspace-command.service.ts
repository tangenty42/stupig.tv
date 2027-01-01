import type { WorkspaceCommand, WorkspaceIssue, WorkspaceReport } from '@shared/content-workspace'
import type { RowDataPacket } from 'mysql2'
import type { WorkspaceRow } from './workspace.repository'
import { ApiError } from '@server/errors/ApiError'
import { batch_rejected_item_limit } from '@shared/api-error'
import { attachment_name_key, choices_for_item, resolve_workspace_name, workspace_issue } from '@shared/content-workspace'
import { attachment_base_name, attachment_has_private_suffix, attachment_inherits_private, attachment_name_without_private_suffix, attachment_path_is_private, attachment_path_join, attachment_privacy, link_file_name_byte_length, split_attachment_editable_name } from '@shared/content/attachment-path'
import { settings } from '@shared/settings'
import { enqueue_object_retirement } from '../object-retirement.repository'
import { begin_namespace_change, finish_namespace_change } from '../references/reference-history.service'
import { attachment_owned_object_keys } from './attachment-objects'
import { privacy_items, require_privacy_confirmation } from './privacy-confirmation'
import { freezes_attachments, stale_folder } from './version-folders'
import { require_workspace_actor } from './workspace-auth.service'
import { active_reservations, node_version, subtree, workspace_transaction, writable_workspace } from './workspace.repository'

type Destination = Pick<WorkspaceRow, 'id' | 'file_name'>
type NamePlan = ReturnType<typeof resolve_workspace_name> & { merge_into?: Destination }

function reserved_upload_path(reservation: RowDataPacket, folder: string) {
  const intent = typeof reservation.intent === 'string' ? JSON.parse(reservation.intent) : reservation.intent
  return intent.target_name ? attachment_path_join(folder, intent.target_name) : undefined
}

export async function execute_workspace_command(actor: number, command: WorkspaceCommand) {
  const result = await workspace_transaction(actor, command.request_id, command.scope_id, command, async (connection) => {
    const before = await begin_namespace_change(connection, command.scope_id)
    if (before.kind === 'legal' && (command.operation === 'set_private' || ('name' in command && attachment_path_is_private(command.name))))
      throw new ApiError(400, '协议附件不支持机密标记，请移除 .good 后缀')
    const { root, rows } = await writable_workspace(connection, command.scope_id, before.kind, command.current_id)
    const { rows: reservations, expired_sessions: upload_sessions } = await active_reservations(connection, command.scope_id)
    const by_id = new Map(rows.map(row => [Number(row.id), row]))
    const versioned = freezes_attachments(before.kind)
    const parent = 'parent_id' in command ? by_id.get((versioned ? command.parent_id === command.current_id : command.operation === 'create_folder' && command.parent_id === 0) ? root : command.parent_id) : undefined
    if (versioned && 'parent_id' in command && (! parent || (parent.id === root && command.parent_id !== command.current_id)))
      stale_folder()
    if ('parent_id' in command && (! parent?.is_folder))
      throw new ApiError(400, '目标目录不存在')
    const requested = 'targets' in command ? command.targets : 'target' in command ? [command.target] : []
    if (versioned && requested.some(target => ! by_id.get(target.id)?.file_name))
      stale_folder()
    // Ignore descendants already covered by a selected root, even for forged clients.
    const roots = requested.filter((target, index) => requested.findIndex(other => other.id === target.id) === index)
      .filter(target => ! requested.some(other => other.id !== target.id && by_id.get(other.id)?.is_folder && by_id.get(target.id)?.file_name.startsWith(`${by_id.get(other.id)!.file_name}/`)))
    const issues: WorkspaceIssue[] = []
    const report: WorkspaceReport = { succeeded: [], skipped: [], renamed: [] }
    const plans: ({ node: WorkspaceRow, path: string, parent: number, members: WorkspaceRow[] }
      | { node: WorkspaceRow, path: null, prune_into?: string })[] = []
    const moved_paths = new Map<number, string>()
    const explicit_private_targets = new Map<string, boolean>()
    // Merge destinations are audit evidence only. References retain their original IDs.
    const merged_folders = new Map<number, string>()
    const record = (item: number, issue: WorkspaceIssue) => {
      if (choices_for_item(command.on_error, item)[issue.category] === 'skip') {
        report.skipped.push({ target: issue.target, code: issue.code, reason: issue.reason })
      }
      // A single recursive merge can exceed the public error limit. Every
      // retry replans the whole batch, applying choices only to the IDs seen.
      else if (issues.length < batch_rejected_item_limit) {
        const node = by_id.get(item)
        issues.push({ ... issue, item, ... (node || item === 0 ? { is_folder: item === 0 || Boolean(node?.is_folder) } : {}) })
      }
    }
    // Resolve against both stored names and earlier successful plans. A moved
    // folder keeps its ID, so its children are indexed under the same parent.
    const slots = new Map<string, Pick<WorkspaceRow, 'id' | 'name' | 'is_folder'>>()
    const slot = (parent: number, name: string) => `${parent}:${attachment_name_key(name)}`
    for (const row of rows)
      slots.set(slot(Number(row.parent_id), row.name), row)
    const plan_move = (node: WorkspaceRow, path: string, parent: number, members: WorkspaceRow[]) => {
      const name = attachment_base_name(path)
      slots.set(slot(parent, name), { id: node.id, is_folder: node.is_folder, name })
      for (const member of members)
        moved_paths.set(member.id, path + member.file_name.slice(node.file_name.length))
      plans.push({ node, path, parent, members })
    }
    const destination_path = (folder: Destination, name: string, private_marker: boolean) => attachment_path_join(folder.file_name, name + (private_marker ? '.good' : ''))
    const plan_name = (raw: string, folder: boolean, owner: WorkspaceRow | null, destination: Destination, private_marker = false): NamePlan => {
      const full = (value: string) => destination_path(destination, value, private_marker)
      if (raw.includes('/') || raw.includes('\\')) {
        const issue = workspace_issue(raw, 'invalid_name', 'INVALID_NAME', '名称不能包含目录分隔符，请重新命名')
        issue.allowed = ['fail', 'skip']
        return { path: full(raw), renamed: [], issue }
      }
      const extension_locked = (value: string) => owner && ! folder && command.operation === 'rename'
        && split_attachment_editable_name(value).locked !== split_attachment_editable_name(attachment_name_without_private_suffix(owner.name)).locked
      const locked_issue = () => {
        const issue = workspace_issue(raw, 'invalid_name', 'EXTENSION_LOCKED', '重命名不能修改文件后缀')
        issue.allowed = ['fail', 'skip']
        return issue
      }
      if (extension_locked(raw))
        return { path: full(raw), renamed: [], issue: locked_issue() }
      const resolved = resolve_workspace_name(raw, folder, choices_for_item(command.on_error, Number(owner?.id ?? 0)), (value) => {
        const name = value + (private_marker ? '.good' : '')
        const key = attachment_name_key(name)
        const existing = slots.get(slot(destination.id, name))
        if (existing && existing.id !== owner?.id && ! (owner && folder && existing.is_folder))
          return 'name_conflict'
        if (reservations.some(item => Number(item.target_parent_id) === Number(destination.id) && item.target_name_key === key))
          return 'reserved'
        return null
      })
      if (! resolved.issue && extension_locked(resolved.path))
        return { path: full(resolved.path), renamed: [], issue: locked_issue() }
      const name = resolved.path + (private_marker ? '.good' : '')
      const existing = folder && owner && slots.get(slot(destination.id, name))
      const merge_into = existing && existing.is_folder && existing.id !== owner?.id
        ? { id: existing.id, file_name: attachment_path_join(destination.file_name, existing.name) }
        : undefined
      const path = merge_into?.file_name ?? full(resolved.path)
      if (link_file_name_byte_length(path) > settings.app.content.attachment.pathMaxBytes)
        resolved.issue = workspace_issue(raw, 'other', 'INVALID_NAME', '完整路径过长')
      return { ... resolved, path, merge_into }
    }
    /**
     * A folder rename/move onto a same-named folder merges the contents in.
     * Every colliding child resolves like an ordinary item; skipped children
     * stay behind and keep the source folder (and their old path) alive.
     */
    const plan_folder_merge = (source: WorkspaceRow, target: Destination) => {
      for (const child of rows.filter(row => Number(row.parent_id) === Number(source.id))) {
        // Inherited access is not a declaration on the file itself; the marker
        // logic mirrors the top-level rename/move planning below.
        const marker = ! child.is_folder && (attachment_has_private_suffix(child.name) || (Boolean(child.is_private) && ! attachment_inherits_private(child.file_name)))
        const raw = child.is_folder ? child.name : attachment_name_without_private_suffix(child.name)
        const resolved_child = plan_name(raw, Boolean(child.is_folder), child, target, marker)
        const child_path = resolved_child.path
        const members = subtree(rows, child)
        const too_long = ! resolved_child.issue && members.some(row => link_file_name_byte_length(`${child_path}${row.file_name.slice(child.file_name.length)}`) > settings.app.content.attachment.pathMaxBytes)
        const issue = resolved_child.issue ?? (too_long ? workspace_issue(child.file_name, 'other', 'INVALID_NAME', '子路径过长') : null)
        if (issue) {
          record(Number(child.id), { ... issue, target: child_path })
          continue
        }
        if (resolved_child.merge_into)
          plan_folder_merge(child, resolved_child.merge_into)
        else
          plan_move(child, child_path, Number(target.id), members)
        report.renamed.push(... resolved_child.renamed)
      }
      plans.push({ node: source, path: null, prune_into: target.file_name })
    }
    if (command.operation === 'create_folder') {
      const resolved = plan_name(command.name, true, null, parent!)
      if (resolved.issue) {
        record(0, { ... resolved.issue, target: resolved.path })
      }
      else {
        await require_workspace_actor(actor, connection, before.kind)
        const name = attachment_base_name(resolved.path)
        await connection.execute(`INSERT INTO content_attachments (entry_id, parent_id, name, name_key, file_name, is_folder, is_private, version, storage_provider)
          VALUES (?, ?, ?, ?, ?, 1, ?, '', 'aliyun')`, [command.scope_id, parent!.id, name, attachment_name_key(name), resolved.path, attachment_path_is_private(resolved.path) ? 1 : 0])
        report.succeeded.push(resolved.path)
        report.renamed.push(... resolved.renamed)
      }
    }
    for (const target of roots) {
      const node = by_id.get(target.id)
      if (! node || node.parent_id === 0) {
        record(target.id, workspace_issue(node?.file_name || String(target.id), 'other', 'NOT_FOUND', '目标不存在或不能操作根目录'))
        continue
      }
      const destination = command.operation === 'move' ? parent! : by_id.get(Number(node.parent_id))!
      // Inherited access is not a declaration on the file itself. Moving it out
      // of a private directory must not manufacture a permanent leaf marker.
      const private_marker = command.operation === 'set_private' ? command.private : ! node.is_folder && (attachment_has_private_suffix(node.name) || (Boolean(node.is_private) && ! attachment_inherits_private(node.file_name)))
      const raw = command.operation === 'rename' ? command.name : command.operation === 'set_private' || ! node.is_folder ? attachment_name_without_private_suffix(node.name) : node.name
      const label = command.operation === 'delete' ? node.file_name : destination_path(destination, raw, private_marker)
      if (node_version(rows, node) !== target.version) {
        record(target.id, workspace_issue(label, 'other', 'SOURCE_CHANGED', '目标或子树已变化，请重新确认'))
        continue
      }
      let issue: WorkspaceIssue | null = null
      const descendants = subtree(rows, node)
      await require_workspace_actor(actor, connection, before.kind)
      const ids = new Set(descendants.map(row => Number(row.id)))
      const protected_source = (id: unknown) => command.operation === 'delete' ? ids.has(Number(id)) : Number(id) === Number(node.id)
      if (reservations.some(item => protected_source(item.source_attachment_id) || (command.operation === 'delete' && ids.has(Number(item.target_parent_id)))))
        issue = workspace_issue(label, 'source_busy', 'SOURCE_BUSY', '目标仍有未完成上传或替换')
      if (command.operation === 'move' && ids.has(Number(parent!.id)))
        issue = workspace_issue(label, 'other', 'MOVE_INTO_SELF', '不能移动到自身或子目录')
      if (issue) {
        record(target.id, issue)
        continue
      }
      if (command.operation === 'delete') {
        plans.push({ node, path: null })
        continue
      }
      if (command.operation === 'set_private' && ! command.private && attachment_inherits_private(node.file_name) && ! attachment_has_private_suffix(node.name)) {
        report.succeeded.push(node.file_name)
        continue
      }
      const resolved = plan_name(raw, Boolean(node.is_folder), node, destination, private_marker)
      if (resolved.issue) {
        record(target.id, { ... resolved.issue, target: resolved.path })
      }
      else if (descendants.some(row => link_file_name_byte_length(resolved.path + row.file_name.slice(node.file_name.length)) > settings.app.content.attachment.pathMaxBytes)) {
        record(target.id, workspace_issue(resolved.path, 'other', 'INVALID_NAME', '子路径过长'))
      }
      else {
        await require_workspace_actor(actor, connection, before.kind)
        const { merge_into } = resolved
        if (merge_into && command.operation !== 'move' && requested.some(item => item.id === merge_into.id)) {
          record(target.id, workspace_issue(resolved.path, 'name_conflict', 'NAME_TAKEN', '目标目录正在被其他操作处理'))
          continue
        }
        // Reservations inside the merged-away subtree cannot follow a merge.
        if (merge_into && reservations.some(item => ids.has(Number(item.target_parent_id)) || ids.has(Number(item.source_attachment_id)))) {
          record(target.id, workspace_issue(merge_into.file_name, 'source_busy', 'SOURCE_BUSY', '目录仍有未完成传输，暂不能合并'))
          continue
        }
        // A reserved upload's processing/access policy cannot follow an ACL
        // change silently. Ordinary same-policy directory renames still work.
        // An intact subtree keeps its internal markers and redaction pairs.
        // A public redaction inside a private folder is not an ACL transition.
        const changes_access = attachment_path_is_private(resolved.path) !== attachment_path_is_private(node.file_name)
        if (changes_access && reservations.some(item => ids.has(Number(item.target_parent_id)) || ids.has(Number(item.source_attachment_id)))) {
          record(target.id, workspace_issue(resolved.path, 'source_busy', 'SOURCE_BUSY', '目录仍有未完成传输，暂不能改变机密状态'))
          continue
        }
        if (merge_into) {
          plan_folder_merge(node, merge_into)
          report.succeeded.push(resolved.path)
          report.renamed.push(... resolved.renamed)
          continue
        }
        // Pending files follow their parent by ID, even several levels down.
        // Check the path adoption will use before moving any part of the batch.
        if (node.is_folder && reservations.some((reservation) => {
          const parent_id = Number(reservation.target_parent_id)
          if (! ids.has(parent_id))
            return false
          const folder = resolved.path + by_id.get(parent_id)!.file_name.slice(node.file_name.length)
          const path = reserved_upload_path(reservation, folder)
          return path && link_file_name_byte_length(path) > settings.app.content.attachment.pathMaxBytes
        })) {
          record(target.id, workspace_issue(resolved.path, 'other', 'INVALID_NAME', '预约上传的目标路径过长'))
          continue
        }
        plan_move(node, resolved.path, Number(destination.id), descendants)
        if (command.operation === 'set_private')
          explicit_private_targets.set(`row:${node.id}`, command.private)
        report.renamed.push(... resolved.renamed)
      }
    }
    if (issues.length)
      throw new ApiError(409, '整批未执行，请处理以下项目', { code: 'BATCH_REJECTED', details: { items: issues, valid_count: plans.length + report.succeeded.length } })
    // Compute final access once. A transient private flag on a public redaction
    // would invalidate its replacement reservation even if corrected at commit.
    const projected_access = attachment_privacy(rows.map(row => ({ path: moved_paths.get(row.id) ?? row.file_name, is_folder: Boolean(row.is_folder) })))
    for (const plan of plans) {
      if (plan.path === null && plan.prune_into) {
        // The merged-away folder row disappears only once every child moved
        // out; children skipped by the user keep it alive.
        const [[remaining]] = await connection.execute<RowDataPacket[]>('SELECT COUNT(*) AS count FROM content_attachments WHERE parent_id = ?', [plan.node.id])
        if (! Number(remaining?.count ?? 0)) {
          await connection.execute('DELETE FROM content_attachments WHERE id = ?', [plan.node.id])
          merged_folders.set(Number(plan.node.id), plan.prune_into)
        }
        continue
      }
      if (plan.path === null) {
        for (const row of subtree(rows, plan.node)) {
          for (const key of attachment_owned_object_keys(row))
            await enqueue_object_retirement(connection, key, command.scope_id, 'delete')
          await connection.execute('DELETE FROM content_attachments WHERE id = ?', [row.id])
        }
      }
      // Successful no-ops still have a receipt, but must not manufacture a new
      // node version or namespace change. Validation and expiry cleanup still run.
      else {
        const is_private = projected_access(plan.path, Boolean(plan.node.is_folder))
        if (plan.path === plan.node.file_name && plan.parent === Number(plan.node.parent_id) && is_private === Boolean(plan.node.is_private)) {
          report.succeeded.push(plan.path)
          continue
        }
        const name = attachment_base_name(plan.path)
        if (is_private !== Boolean(plan.node.is_private))
          await connection.execute('UPDATE content_attachments SET read_revision = read_revision + 1 WHERE id = ?', [plan.node.id])
        await connection.execute('UPDATE content_attachments SET parent_id = ?, name = ?, name_key = ?, is_private = ?, node_revision = node_revision + 1 WHERE id = ?',
          [plan.parent, name, attachment_name_key(name), is_private ? 1 : 0, plan.node.id])
        for (const child of plan.members) {
          const path = moved_paths.get(child.id)!
          const child_private = projected_access(path, Boolean(child.is_folder))
          if (child.id !== plan.node.id && child_private !== Boolean(child.is_private)) {
            await connection.execute('UPDATE content_attachments SET is_private = ?, read_revision = read_revision + 1, node_revision = node_revision + 1 WHERE id = ?', [child_private ? 1 : 0, child.id])
          }
          await connection.execute('UPDATE content_attachments SET file_name = ? WHERE id = ?', [path, child.id])
        }
      }
      report.succeeded.push(plan.path ?? plan.node.file_name)
    }
    // Session targets follow their parent identity. The final name itself stays reserved.
    const { rows: current } = await writable_workspace(connection, command.scope_id, before.kind, command.current_id, false)
    const moved = new Map<string, string>()
    for (const reservation of reservations) {
      const directory = current.find(row => Number(row.id) === Number(reservation.target_parent_id))
      const path = directory && reserved_upload_path(reservation, directory.file_name)
      if (path && path !== reservation.target_path) {
        await connection.execute('UPDATE content_transfer_sessions SET target_path = ?, revision = revision + 1 WHERE id = ?', [path, reservation.id])
        upload_sessions.push(String(reservation.id))
        moved.set(String(reservation.id), path)
      }
    }
    const after = reservations.map(item => ({ ... item, target_path: moved.get(String(item.id)) ?? item.target_path }))
    if (before.kind === 'legal' && current.some(row => row.is_private || attachment_path_is_private(row.file_name)))
      throw new ApiError(400, '协议附件不支持机密标记，请移除 .good 后缀')
    require_privacy_confirmation(privacy_items(rows, reservations), privacy_items(current, after), command.privacy_digest, undefined, explicit_private_targets)
    const still_inherited_private = new Set<string>()
    if (command.operation === 'rename' || (command.operation === 'set_private' && ! command.private)) {
      const current_paths = new Map(current.map(row => [row.file_name, row]))
      const current_by_id = new Map(current.map(row => [Number(row.id), row]))
      const is_private = attachment_privacy(current.map(row => ({ path: row.file_name, is_folder: Boolean(row.is_folder) })))
      for (const target of roots) {
        const previous = by_id.get(target.id)
        if (! previous || ! attachment_has_private_suffix(previous.name))
          continue
        // A partially merged source still exists and keeps its own declaration.
        const next = current_by_id.get(target.id) ?? current_paths.get(merged_folders.get(target.id) ?? '')
        if (next && ! attachment_has_private_suffix(next.name)
          && attachment_inherits_private(next.file_name) && is_private(next.file_name, Boolean(next.is_folder))) {
          still_inherited_private.add(next.file_name)
        }
      }
    }
    const refresh = await finish_namespace_change(connection, before, merged_folders)
    if (upload_sessions.length)
      refresh.upload_sessions = upload_sessions
    return { ... report, ... (still_inherited_private.size ? { still_inherited_private: [... still_inherited_private] } : {}), refresh }
  })
  const { refresh: _refresh, ... report } = result
  return report
}
