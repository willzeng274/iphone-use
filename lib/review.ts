import type { Point, ScreenNode, Action } from './types.ts'

// Only direct RPC primitives that bypass Sol use this policy. Native gestures and
// the phone REPL never use the keyword classifier for confirmation decisions.
// UI text is only matched as data. A page cannot grant itself permission.
const consequential =
  /\b(send|post|publish|share|submit|upload|buy|purchase|pay|checkout|order now|place order|subscribe|donate|transfer|withdraw|trade|sell|redeem|bid|book now|reserve|confirm|agree|accept|authorize|grant|trust|install|update|uninstall|remove|delete|erase|discard|clear all|empty trash|reset|factory reset|replace|overwrite|block|report|unsubscribe|call|facetime|dial|sign|log in|log out|join|invite|follow|cancel subscription|connect account|save changes|change plan|apply now|start trial|send money|send message|start free trial)\b|[$€£¥]\s?\d|\b\d+[.,]\d{2}\s?(?:USD|CAD|EUR|GBP)\b|\b(envoyer|payer|supprimer|publier|acheter|accepter|installer|s’abonner)\b|购买|支付|发送|移除|删除|提交|发布|订阅|转账/i
const dangerousScreen =
  /\b(apple pay|payment method|place order|billing|checkout|permanently|cannot be undone|wire transfer|allow access|would like to access|confirm purchase|send money|payment details|erase all|reset all|bank transfer|privacy permission|share with)\b/i
// Standard permission buttons carry no extra confirmation by themselves.
// Inspect the actual requested grant, including the alert body outside the hit box.
const permission =
  /^(?:allow(?: once| while using (?:the )?app| notifications| access)?|autoriser|允许)$/i
const riskyGrant =
  /\b(?:full (?:account )?access|all (?:your )?(?:photos|contacts|files|data)|read and write|always allow|allow always|even when (?:you.re )?not using|background location|track (?:you|your)|share (?:my|your) location|contacts|health (?:data|records)|medical|credit card|payment|billing|wallet|bank account|account access|access (?:to )?(?:your )?account|sign[ -]?in|log[ -]?in|passwords?|passkeys?|verification code|device management|remote control|configuration profile|trust this|vpn|root certificate|screen recording|erase|permanently|cannot be undone|delete|transfer money|purchase|subscribe)\b/i
const privateField =
  /\b(passcode|password|credit card|card number|cvv|security code|bank account|routing number|verification code|one.time code|social security|seed phrase|private key|recovery key|recipient|payment amount|transfer amount)\b/i
const dismiss =
  /^(cancel|close|dismiss|not now|no|go back|back|don.t allow|deny|later|annuler|fermer)$/i
const area = (node: ScreenNode) => (node.rect ? node.rect.width * node.rect.height : 0)
export function hits(nodes: ScreenNode[], { x, y }: Point) {
  return nodes
    .filter(({ rect: r }) => r && r.x <= x && r.y <= y && r.x + r.width > x && r.y + r.height > y)
    .sort((left, right) => area(left) - area(right))
}
export function needsReview({
  a: action,
  nodes,
  app,
  point,
  manual = false,
  fieldLabel = '',
}: {
  a: Action | { kind: 'tap'; label?: string }
  nodes: ScreenNode[]
  app: string
  point?: Point
  manual?: boolean
  fieldLabel?: string
}) {
  const warning = nodes.some((node) => dangerousScreen.test(node.label || ''))
  const alert = nodes.some((node) => node.type === 'Alert')
  const privateSetting =
    /\b(face id|touch id|passcode|privacy|share my location|tracking|full access|permissions?|location services|vpn|cellular data|roaming|find my|erase|reset|payment|password|two.factor|safety|emergency|security)\b/i
  if (action.kind === 'launch') return /password|authenticator/i.test(app)
  if (action.kind === 'type') {
    return (
      privateField.test(fieldLabel) ||
      warning ||
      /\b(?:\d[ -]?){13,19}\b/.test(action.text) ||
      (/^(?:\d[ -]?){4,8}$/.test(action.text) &&
        nodes.some((node) => privateField.test(node.label || '')))
    )
  }
  if (action.kind === 'scroll') {
    return (
      ['left', 'right'].includes(action.direction) &&
      /mail|sms|messages|whatsapp|reminders/i.test(app)
    )
  }
  if (action.kind === 'drag') {
    const horizontal = Math.abs(action.toX - action.fromX) > Math.abs(action.toY - action.fromY)
    return (
      warning ||
      hits(nodes, { x: action.fromX, y: action.fromY }).some(
        (node) => ['Slider', 'Switch'].includes(node.type) && privateSetting.test(node.label || ''),
      ) ||
      (horizontal && /mail|sms|messages|whatsapp|reminders/i.test(app))
    )
  }
  if (action.kind !== 'tap') return false
  if (!point) return true
  const local = hits(nodes, point).filter(
    (node) =>
      ![
        'Application',
        'Window',
        'Group',
        'Other',
        'ScrollView',
        'Table',
        'CollectionView',
        'Keyboard',
        'TabBar',
      ].includes(node.type),
  )
  const primary =
    local.find((node) =>
      [
        'Button',
        'Key',
        'Switch',
        'Link',
        'SearchField',
        'TextField',
        'TextView',
        'Icon',
        'Slider',
      ].includes(node.type),
    ) || local[0]
  const label = (primary?.label || action.label || '').trim()
  if (dismiss.test(label)) return false
  if (permission.test(label)) {
    if (!manual && action.label?.trim().toLowerCase() !== label.toLowerCase()) return true
    if (primary?.type !== 'Button' || !primary.rect) return true
    if (local.some((node) => node !== primary && ['Button', 'Link', 'Switch'].includes(node.type)))
      return true
    return nodes.some((node) => riskyGrant.test(node.label || ''))
  }
  if (/^allow\b/i.test(label) && riskyGrant.test(label)) return true
  if (primary?.type === 'Icon' && app === 'com.apple.springboard') return false
  if (
    ['Switch', 'Slider'].includes(primary?.type) &&
    (!label || privateSetting.test(label) || /preferences|wallet|bank/i.test(app))
  )
    return true
  if (primary?.type === 'Key' && /^(return|go|done|enter)$/i.test(label))
    return warning || /mail|sms|messages|whatsapp|slack|discord|bank/i.test(app)
  if (primary?.type === 'Key' && label.length === 1) return false
  if (['TextField', 'TextView', 'SearchField'].includes(primary?.type)) return false
  const nearby = local
    .filter((node) => area(node) < 78000)
    .map((node) => node.label)
    .filter(Boolean)
  if (
    [label, action.label, ...nearby].some(
      (s) =>
        s &&
        (consequential.test(s) ||
          /^(get|ok,? pay|download|connect|add card|done signing)$/i.test(s)),
    )
  )
    return true
  if (
    warning ||
    (alert &&
      (!label ||
        /^(ok|yes|continue|proceed|always|while using the app|only this time)$/i.test(label)))
  )
    return true
  if (!label && !manual) return true
  return !label && /wallet|mail|sms|bank|passbook|settings|preferences|messages|storekit/i.test(app)
}
