// デプロイ時に wrangler.toml のプレースホルダー行を置き換える。
//   # __WORKER_NAME__   → name = "<WORKER_NAME>"（必須）
//   # __DEPLOY_TARGET__ → 公開先の設定
//       CUSTOM_DOMAIN が空      → workers.dev で公開
//       CUSTOM_DOMAIN が指定済み → そのカスタムドメインのみで公開（workers.dev とプレビュー URL は無効）
import { readFileSync, writeFileSync } from 'node:fs'

const file = process.argv[2] ?? 'wrangler.toml'

function fail(message) {
	console.error(`::error::${message}`)
	process.exit(1)
}

// Worker 名：英小文字・数字・ハイフンのみ、先頭と末尾はハイフン不可、63 文字以内
const WORKER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
// ホスト名のみ許可（スキーム・パス・ワイルドカード・TOML を壊す文字は不可）
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

const workerName = (process.env.WORKER_NAME ?? '').trim()
if (workerName === '') fail('WORKER_NAME is not set (GitHub Variables)')
if (!WORKER_NAME.test(workerName)) {
	fail(`WORKER_NAME must be 1-63 lowercase letters, digits or hyphens (not starting or ending with a hyphen): ${JSON.stringify(workerName)}`)
}
console.log(`Worker name: ${workerName}`)

const domain = (process.env.CUSTOM_DOMAIN ?? '').trim().toLowerCase()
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
	fail(`CUSTOM_DOMAIN is not a valid hostname: ${JSON.stringify(domain)}`)
}

const replacements = {
	'# __WORKER_NAME__': [`name = "${workerName}"`],
	'# __DEPLOY_TARGET__': target,
}

const lines = readFileSync(file, 'utf8').split('\n')
for (const marker of Object.keys(replacements)) {
	if (lines.filter(l => l.trim() === marker).length !== 1) {
		fail(`${file} must contain exactly one "${marker}" line`)
	}
}
writeFileSync(file, lines.map(l => (replacements[l.trim()] ?? [l]).join('\n')).join('\n'))
