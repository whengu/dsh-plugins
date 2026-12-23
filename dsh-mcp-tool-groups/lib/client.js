/**
 * dsh-mcp-tool-groups — browser half: the Plugins-page row configuration page.
 *
 * Contributes a `plugins.row.config` entry keyed by
 * `dsh-mcp-tool-groups#mcp-tool-groups`. The page uses the official row form
 * (`form.state` / `form.mutate`) supplied by the Plugins page, so saves go
 * through the DSH settings service and ConfigEditor into the profile/home
 * Cordis patch with revision checks and live volatile updates.
 *
 * Users can add, edit, or delete any number of groups; each group supports
 * exact tool names and wildcard/prefix patterns. The default remains the two
 * built-in groups (browser and remote SiYuan note).
 *
 * Executing this script only registers the lazy factory; all module work
 * happens inside the factory.
 */
window.__ModuleLoader__.load({
  id: 'dsh-mcp-tool-groups',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'mcpToolGroups'
    const SLOT = 'plugins.row.config'
    const KEY = 'dsh-mcp-tool-groups#mcp-tool-groups'

    const INPUT_STYLE = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '7px 9px',
      borderRadius: '6px',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'transparent',
      color: 'var(--dsw-alias-label-primary)',
      font: 'inherit',
      lineHeight: 1.5,
    }

    const TEXTAREA_STYLE = {
      ...INPUT_STYLE,
      resize: 'vertical',
      minHeight: '68px',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: '12px',
    }

    const BUTTON_STYLE = {
      padding: '6px 12px',
      borderRadius: '6px',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'transparent',
      color: 'var(--dsw-alias-label-primary)',
      font: 'inherit',
      cursor: 'pointer',
    }

    const PRIMARY_BUTTON_STYLE = {
      ...BUTTON_STYLE,
      borderColor: 'var(--dsw-alias-brand-primary)',
      color: 'var(--dsw-alias-brand-primary)',
    }

    const LABEL_STYLE = {
      display: 'grid',
      gap: '4px',
      fontSize: '13px',
      color: 'var(--dsw-alias-label-primary)',
    }

    const HINT_STYLE = {
      fontSize: '12px',
      color: 'var(--dsw-alias-label-tertiary)',
      lineHeight: 1.5,
    }

    const CARD_STYLE = {
      border: '1px solid var(--dsw-alias-border-l2)',
      borderRadius: '8px',
      padding: '14px',
      display: 'grid',
      gap: '12px',
    }

    const DICTIONARIES = {
      zh: {
        summary: '按组按需加载 MCP 工具：默认隐藏，调用该组的 loader 工具后对当前 agent 可见。',
        intro: '分组里的 MCP 工具默认不出现在 agent 的工具列表中；agent 调用该组的 loader 工具后，该组当前存在的工具才会进入调用者 agent 的下一步工具列表。可自由添加、删除或修改任意分组，并配置精确工具名或通配/前缀模式；保存后立即生效，所有 live agent 已加载的组会恢复为默认隐藏。',
        groupsTitle: '工具分组',
        groupTitle: '分组 {index}',
        removeGroup: '删除此分组',
        addGroup: '添加分组',
        restoreDefaults: '填入默认两组',
        discard: '放弃修改',
        save: '保存',
        saving: '正在保存…',
        loading: '正在读取配置…',
        unavailable: '当前无法读取该插件的配置表单。',
        readOnly: '配置当前只读，无法保存。',
        saveFailed: '保存失败：',
        refused: '保存被拒绝：配置未通过校验或版本已过期。',
        unchanged: '没有需要保存的修改。',
        savedNotice: '已保存并立即生效。已加载的组已恢复为默认隐藏，agent 需要时会重新调用 loader。',
        defaultsNotice: '已填入默认的浏览器组与远程思源笔记组，点击「保存」后生效。',
        noGroups: '当前没有分组。保存后插件不会隐藏任何工具。',
        fieldName: '组名',
        hintName: '用于返回文案和状态标识，组内唯一。',
        fieldLoader: 'loader 工具名',
        hintLoader: '模型可见的工具名，只允许字母、数字、下划线和连字符，最长 64 个字符。',
        fieldDescription: 'loader 工具描述',
        hintDescription: '告诉模型这个工具加载哪类工具、什么时候调用。',
        fieldTools: '精确工具名（每行一个）',
        hintTools: '例如 mcp__local__siyuan_search。可留空。',
        fieldPatterns: '通配/前缀模式（每行一个）',
        hintPatterns: '例如 mcp__local__chrome_* 或 mcp__local__siyuan_*（匹配此前缀的工具）。* 匹配任意字符，可留空。',
        removeAria: '删除分组 {index}',
      },
      en: {
        summary: 'Load MCP tools by group on demand: hidden by default, revealed to the calling agent by the group loader.',
        intro: 'Grouped MCP tools are absent from an agent tool list by default. After an agent calls the group loader, the tools that currently exist for that group enter the calling agent tool list on the next step. Add, remove, or edit any number of groups with exact tool names or wildcard/prefix patterns; saving applies immediately and resets every live agent back to hidden groups.',
        groupsTitle: 'Tool groups',
        groupTitle: 'Group {index}',
        removeGroup: 'Remove group',
        addGroup: 'Add group',
        restoreDefaults: 'Fill in default groups',
        discard: 'Discard changes',
        save: 'Save',
        saving: 'Saving…',
        loading: 'Loading configuration…',
        unavailable: 'The configuration form for this plugin is not available right now.',
        readOnly: 'Configuration is read-only and cannot be saved.',
        saveFailed: 'Save failed: ',
        refused: 'Save refused: validation failed or the revision is stale.',
        unchanged: 'There are no changes to save.',
        savedNotice: 'Saved and applied immediately. Loaded groups are hidden again; agents call the loader when needed.',
        defaultsNotice: 'Filled in the default browser and remote SiYuan note groups. Click Save to apply them.',
        noGroups: 'No groups configured. After saving, the plugin hides no tools.',
        fieldName: 'Group name',
        hintName: 'Used in result text and state; unique within the groups.',
        fieldLoader: 'Loader tool name',
        hintLoader: 'Model-facing tool name: letters, digits, underscores and hyphens, at most 64 characters.',
        fieldDescription: 'Loader description',
        hintDescription: 'Tells the model which tools this loader exposes and when to call it.',
        fieldTools: 'Exact tool names (one per line)',
        hintTools: 'For example mcp__local__siyuan_search. Optional.',
        fieldPatterns: 'Wildcard/prefix patterns (one per line)',
        hintPatterns: 'For example mcp__local__chrome_* or mcp__local__siyuan_* (matches tools with that prefix). * matches any characters. Optional.',
        removeAria: 'Remove group {index}',
      },
    }

    function cloneGroups(groups) {
      return (Array.isArray(groups) ? groups : []).map((group) => ({
        name: typeof group?.name === 'string' ? group.name : '',
        loader: typeof group?.loader === 'string' ? group.loader : '',
        description: typeof group?.description === 'string' ? group.description : '',
        toolsText: Array.isArray(group?.tools) ? group.tools.join('\n') : '',
        patternsText: Array.isArray(group?.patterns) ? group.patterns.join('\n') : '',
      }))
    }

    function splitLines(text) {
      return String(text ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
    }

    function toGroups(groups) {
      return groups.map((group) => ({
        name: group.name,
        loader: group.loader,
        description: group.description,
        tools: splitLines(group.toolsText),
        patterns: splitLines(group.patternsText),
      }))
    }

    function ConfigPage(props) {
      if (props.view === 'summary') return props.t('summary')
      return h(Editor, { t: props.t, form: props.form })
    }

    function Editor({ t, form }) {
      const snapshot = form === undefined ? undefined : form.state
      const revision = snapshot === undefined ? undefined : snapshot.revision
      const valueRef = React.useRef(undefined)
      valueRef.current = snapshot === undefined ? undefined : snapshot.value
      const baseRef = React.useRef(undefined)
      baseRef.current = snapshot === undefined ? undefined : snapshot.base
      const [groups, setGroups] = React.useState(() => cloneGroups(snapshot?.value?.groups))
      const [saving, setSaving] = React.useState(false)
      const [notice, setNotice] = React.useState(null)

      // Re-seed when the Host accepts a new section (first load and later
      // saves/windows). Keying on the revision preserves a half-typed draft
      // across plain describe refreshes.
      React.useEffect(() => {
        setGroups(cloneGroups(valueRef.current?.groups))
        setNotice(null)
      }, [revision])

      if (form === undefined || snapshot === undefined) {
        return h('p', { style: { margin: 0, ...HINT_STYLE } }, t('unavailable'))
      }
      if (snapshot.status === 'unavailable') {
        return h('p', { style: { margin: 0, ...HINT_STYLE } }, t('unavailable'))
      }
      if (snapshot.status === 'loading' || snapshot.value === undefined) {
        return h('p', { style: { margin: 0, color: 'var(--dsw-alias-label-secondary)' } }, t('loading'))
      }

      const locked = saving || snapshot.writable === false
      const baseGroups = baseRef.current?.groups
      const defaultsAvailable = Array.isArray(baseGroups)

      const updateGroup = (index, field, value) => {
        setGroups((previous) => previous.map((group, groupIndex) => (
          groupIndex === index ? { ...group, [field]: value } : group
        )))
        setNotice(null)
      }

      const addGroup = () => {
        setGroups((previous) => [...previous, {
          name: '',
          loader: '',
          description: '',
          toolsText: '',
          patternsText: '',
        }])
        setNotice(null)
      }

      const removeGroup = (index) => {
        setGroups((previous) => previous.filter((_, groupIndex) => groupIndex !== index))
        setNotice(null)
      }

      const restoreDefaults = () => {
        if (!Array.isArray(baseRef.current?.groups)) return
        setGroups(cloneGroups(baseRef.current.groups))
        setNotice({ kind: 'info', text: t('defaultsNotice') })
      }

      const discard = () => {
        setGroups(cloneGroups(valueRef.current?.groups))
        setNotice(null)
      }

      const save = async () => {
        if (locked || form === undefined) return
        const nextGroups = toGroups(groups)
        const acceptedGroups = Array.isArray(valueRef.current?.groups) ? valueRef.current.groups : []
        if (JSON.stringify(nextGroups) === JSON.stringify(acceptedGroups)) {
          setNotice({ kind: 'info', text: t('unchanged') })
          return
        }
        setSaving(true)
        setNotice(null)
        try {
          const accepted = await form.mutate(
            [{ op: 'set', path: ['groups'], value: nextGroups }],
            revision,
          )
          setNotice(accepted === true
            ? { kind: 'ok', text: t('savedNotice') }
            : { kind: 'error', text: t('refused') })
        } catch (error) {
          setNotice({
            kind: 'error',
            text: `${t('saveFailed')}${error instanceof Error ? error.message : String(error)}`,
          })
        } finally {
          setSaving(false)
        }
      }

      const noticeColor = notice?.kind === 'error'
        ? 'var(--dsw-alias-state-error-primary)'
        : 'var(--dsw-alias-label-secondary)'
      const disabled = locked || saving

      return h(
        'div',
        { style: { display: 'grid', gap: '14px', maxWidth: '760px' } },
        h('p', { style: { margin: 0, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.6 } }, t('intro')),
        snapshot.writable === false
          ? h('p', { style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, t('readOnly'))
          : null,
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } },
          h('h3', { style: { margin: 0, fontSize: '14px', color: 'var(--dsw-alias-label-primary)' } }, t('groupsTitle')),
          h('button', { type: 'button', disabled: disabled, onClick: addGroup, style: BUTTON_STYLE }, t('addGroup')),
        ),
        groups.length === 0
          ? h('p', { style: { margin: 0, ...HINT_STYLE } }, t('noGroups'))
          : groups.map((group, index) => h(
            'section',
            { key: index, style: CARD_STYLE },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } },
              h('strong', { style: { fontSize: '13px' } }, t('groupTitle', { index: index + 1 })),
              h('button', {
                type: 'button',
                'aria-label': t('removeAria', { index: index + 1 }),
                disabled: disabled,
                onClick: () => removeGroup(index),
                style: BUTTON_STYLE,
              }, t('removeGroup')),
            ),
            h(
              'div',
              { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' } },
              h(
                'label',
                { style: LABEL_STYLE },
                h('span', {}, t('fieldName')),
                h('input', {
                  type: 'text',
                  value: group.name,
                  disabled: disabled,
                  onChange: (event) => updateGroup(index, 'name', event.target.value),
                  style: INPUT_STYLE,
                }),
                h('span', { style: HINT_STYLE }, t('hintName')),
              ),
              h(
                'label',
                { style: LABEL_STYLE },
                h('span', {}, t('fieldLoader')),
                h('input', {
                  type: 'text',
                  value: group.loader,
                  disabled: disabled,
                  onChange: (event) => updateGroup(index, 'loader', event.target.value),
                  style: { ...INPUT_STYLE, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
                }),
                h('span', { style: HINT_STYLE }, t('hintLoader')),
              ),
            ),
            h(
              'label',
              { style: LABEL_STYLE },
              h('span', {}, t('fieldDescription')),
              h('textarea', {
                rows: 3,
                value: group.description,
                disabled: disabled,
                onChange: (event) => updateGroup(index, 'description', event.target.value),
                style: { ...INPUT_STYLE, resize: 'vertical', minHeight: '62px' },
              }),
              h('span', { style: HINT_STYLE }, t('hintDescription')),
            ),
            h(
              'div',
              { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' } },
              h(
                'label',
                { style: LABEL_STYLE },
                h('span', {}, t('fieldTools')),
                h('textarea', {
                  rows: 4,
                  value: group.toolsText,
                  disabled: disabled,
                  onChange: (event) => updateGroup(index, 'toolsText', event.target.value),
                  style: TEXTAREA_STYLE,
                }),
                h('span', { style: HINT_STYLE }, t('hintTools')),
              ),
              h(
                'label',
                { style: LABEL_STYLE },
                h('span', {}, t('fieldPatterns')),
                h('textarea', {
                  rows: 4,
                  value: group.patternsText,
                  disabled: disabled,
                  onChange: (event) => updateGroup(index, 'patternsText', event.target.value),
                  style: TEXTAREA_STYLE,
                }),
                h('span', { style: HINT_STYLE }, t('hintPatterns')),
              ),
            ),
          )),
        notice === null
          ? null
          : h('p', { role: 'status', style: { margin: 0, fontSize: '12px', color: noticeColor, lineHeight: 1.5 } }, notice.text),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
          h('button', { type: 'button', disabled, onClick: save, style: PRIMARY_BUTTON_STYLE }, saving ? t('saving') : t('save')),
          h('button', { type: 'button', disabled: disabled || !defaultsAvailable, onClick: restoreDefaults, style: BUTTON_STYLE }, t('restoreDefaults')),
          h('button', { type: 'button', disabled, onClick: discard, style: BUTTON_STYLE }, t('discard')),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'mcp-tool-groups: dictionaries')
        ctx.effect(
          () => ctx.slots.inject(SLOT, () => ctx.slots.register({
            name: SLOT,
            key: KEY,
            locale: NS,
          }, ConfigPage)),
          'mcp-tool-groups: config page',
        )
      },
    }
  },
})
