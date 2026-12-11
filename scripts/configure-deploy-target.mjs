// wrangler.toml の「# __DEPLOY_TARGET__」行を、公開先の設定に置き換える。
//   CUSTOM_DOMAIN が空      → workers.dev で公開
//   CUSTOM_DOMAIN が指定済み → そのカスタムドメインのみで公開（workers.dev とプレビュー URL は無効）
import { readFileSync, writeFileSync } from 'node:fs'

const file = process.argv[2] ?? 'wrangler.toml'
const marker = '# __DEPLOY_TARGET__'
const domain = (process.env.CUSTOM_DOMAIN ?? '').trim().toLowerCase()

// ホスト名のみ許可（スキーム・パス・ワイルドカード・TOML を壊す文字は不可）
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

let target
if (domain === '') {
	target = ['workers_dev = true', 'preview_urls = false']
	console.log('Deploy target: workers.dev')
} else if (HOSTNAME.test(domain)) {
	target = [
		'workers_dev = false',
		'preview_urls = false',
		`routes = [{ pattern = "${domain}", custom_domain = true }]`,
	]
	console.log(`Deploy target: custom domain ${domain} (workers.dev disabled)`)
} else {
	console.error(`::error::CUSTOM_DOMAIN is not a valid hostname: ${JSON.stringify(domain)}`)
	process.exit(1)
}

const src = readFileSync(file, 'utf8')
if (src.split('\n').filter(l => l.trim() === marker).length !== 1) {
	console.error(`::error::${file} must contain exactly one "${marker}" line`)
	process.exit(1)
}
writeFileSync(file, src.split('\n').map(l => (l.trim() === marker ? target.join('\n') : l)).join('\n'))
