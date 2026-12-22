import { createElement, memo, useMemo, type ReactNode } from "react";
import styles from "./rook.module.css";

type Block =
	| { kind: "heading"; level: number; text: string }
	| { kind: "paragraph"; text: string }
	| { kind: "code"; text: string }
	| { kind: "list"; ordered: boolean; start: number; items: Block[][] }
	| { kind: "quote"; blocks: Block[] }
	| { kind: "table"; head: string[]; rows: string[][] }
	| { kind: "rule" };

const FENCE = /^ {0,3}(`{3,}|~{3,})([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(?=\S)/;
const TABLE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;

const isOrdered = (item: RegExpExecArray) => /\d/.test(item[2]!);
const isTable = (lines: readonly string[], at: number) => lines[at]!.includes("|") && TABLE.test(lines[at + 1] ?? "");
const cells = (line: string) => line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim());

/** Whether the line at `at` ends the paragraph above it. A number other than 1 stays prose, such as a year. */
function interrupts(lines: readonly string[], at: number) {
	const line = lines[at]!;
	const item = ITEM.exec(line);
	return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || isTable(lines, at)
		|| (item !== null && (!isOrdered(item) || Number.parseInt(item[2]!) === 1));
}

function parse(source: string): Block[] {
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	const blocks: Block[] = [];
	let at = 0;
	while (at < lines.length) {
		const line = lines[at]!;
		if (!line.trim()) {
			at++;
			continue;
		}
		const fence = FENCE.exec(line);
		if (fence) {
			const body: string[] = [];
			const close = new RegExp(`^ {0,3}${fence[1]![0]}{${fence[1]!.length},}\\s*$`);
			// A fence that is still open runs to the end, so a streaming draft shows its code at once.
			for (at++; at < lines.length && !close.test(lines[at]!); at++) body.push(lines[at]!);
			at++;
			blocks.push({ kind: "code", text: body.join("\n") });
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading) {
			blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]! });
			at++;
			continue;
		}
		if (RULE.test(line)) {
			blocks.push({ kind: "rule" });
			at++;
			continue;
		}
		if (QUOTE.test(line)) {
			const body: string[] = [];
			for (; at < lines.length && QUOTE.test(lines[at]!); at++) body.push(lines[at]!.replace(QUOTE, ""));
			blocks.push({ kind: "quote", blocks: parse(body.join("\n")) });
			continue;
		}
		if (isTable(lines, at)) {
			const head = cells(line);
			const rows: string[][] = [];
			for (at += 2; at < lines.length && lines[at]!.includes("|"); at++) rows.push(cells(lines[at]!));
			blocks.push({ kind: "table", head, rows });
			continue;
		}
		const first = ITEM.exec(line);
		if (first) {
			const items: string[][] = [];
			let inset = 0;
			for (; at < lines.length; at++) {
				const next = lines[at]!;
				const item = ITEM.exec(next);
				const indent = next.search(/\S/);
				if (item && isOrdered(item) === isOrdered(first) && (!items.length || indent < inset) && !RULE.test(next)) {
					inset = item[0].length;
					items.push([next.slice(inset)]);
				} else if (indent < 0) {
					const later = lines.slice(at + 1).find(each => each.trim());
					const sibling = later === undefined ? null : ITEM.exec(later);
					if (later === undefined || (later.search(/\S/) < inset
						&& !(sibling && isOrdered(sibling) === isOrdered(first)))) break;
					items.at(-1)!.push("");
				} else if (indent > first[1]!.length || (lines[at - 1]!.trim() && !interrupts(lines, at))) {
					items.at(-1)!.push(next.slice(Math.min(indent, inset)));
				} else break;
			}
			blocks.push({
				kind: "list", ordered: isOrdered(first), start: Number.parseInt(first[2]!) || 0,
				items: items.map(item => parse(item.join("\n"))),
			});
			continue;
		}
		const body = [line];
		for (at++; at < lines.length && lines[at]!.trim() && !interrupts(lines, at); at++) body.push(lines[at]!);
		blocks.push({ kind: "paragraph", text: body.join("\n") });
	}
	return blocks;
}

const INLINE = new RegExp([
	/\\(?<escaped>[\\`*_{}[\]()#+\-.!>~|])/,
	/(?<ticks>`+)(?<code>[^`]|[^`][\s\S]*?[^`])\k<ticks>(?!`)/,
	/!?\[(?<label>[^\]\n]*)\]\((?<href>[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\)/,
	/\*\*(?=\S)(?<bold>[\s\S]+?)(?<=\S)\*\*(?!\*)/,
	/(?<!\w)__(?=\S)(?<strong>[\s\S]+?)(?<=\S)__(?!\w)/,
	/\*(?=[^\s*])(?<italic>[\s\S]*?[^\s*])\*(?!\*)/,
	/(?<!\w)_(?=[^\s_])(?<emphasis>[\s\S]*?[^\s_])_(?!\w)/,
	/(?<url>https?:\/\/[^\s<>]*[^\s<>.,;:!?)'"\]*_`])/,
	/(?<fileUrl>file:\/\/[^\s<>)\]"'`,]+)/,
].map(part => part.source).join("|"), "g");

/** The address, only when it opens a web page. Any other scheme, such as javascript:, is never a link. */
export function webAddress(href: string) {
	return /^https?:\/\//i.test(href) && URL.canParse(href) ? href : undefined;
}

/** Short basename label for a local file:// URI so raw paths never spill across cards. */
function fileLabel(target: string, label?: string): string | undefined {
	if (!/^file:\/\//i.test(target)) return undefined;
	const cleanLabel = label?.trim();
	if (cleanLabel && !/^file:\/\//i.test(cleanLabel)) return cleanLabel;
	const stripped = target.replace(/^file:\/\//i, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
	return stripped.split("/").pop() || stripped;
}

function inline(text: string): ReactNode[] {
	const nodes: ReactNode[] = [];
	let from = 0;
	for (const match of text.matchAll(INLINE)) {
		const { escaped, code, label, href, bold, strong, italic, emphasis, url, fileUrl } = match.groups!;
		const key = match.index;
		if (key > from) nodes.push(text.slice(from, key));
		from = key + match[0].length;
		if (escaped !== undefined) nodes.push(escaped);
		else if (code !== undefined) nodes.push(<code key={key}>{code}</code>);
		else if (bold ?? strong) nodes.push(<strong key={key}>{inline((bold ?? strong)!)}</strong>);
		else if (italic ?? emphasis) nodes.push(<em key={key}>{inline((italic ?? emphasis)!)}</em>);
		else {
			const target = (url ?? fileUrl ?? href)!;
			const address = webAddress(target);
			const local = fileLabel(target, label);
			if (address) nodes.push(<a key={key} href={address} rel="noopener noreferrer" target="_blank">
				{label ? inline(label) : target}
			</a>);
			else if (local) nodes.push(<code key={key}>{local}</code>);
			// A non-web target cannot open from this page. Keep both the words and the target readable.
			else nodes.push(<span key={key}>{label && label !== target ? <>{inline(label)} </> : null}<code>{target}</code></span>);
		}
	}
	if (from < text.length) nodes.push(text.slice(from));
	return nodes;
}

function Blocks({ blocks }: { blocks: readonly Block[] }): ReactNode {
	return blocks.map((block, index) => {
		switch (block.kind) {
			case "heading": return createElement(`h${Math.min(6, block.level + 2)}`, { key: index }, inline(block.text));
			case "paragraph": return <p key={index}>{inline(block.text)}</p>;
			case "code": return <pre key={index}><code>{block.text}</code></pre>;
			case "quote": return <blockquote key={index}><Blocks blocks={block.blocks} /></blockquote>;
			case "rule": return <hr key={index} />;
			case "table": return <div key={index} className={styles.table}><table>
				<thead><tr>{block.head.map((cell, i) => <th key={i}>{inline(cell)}</th>)}</tr></thead>
				<tbody>{block.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{inline(cell)}</td>)}</tr>)}</tbody>
			</table></div>;
			case "list": {
				const items = block.items.map((item, i) => <li key={i}><Blocks blocks={item} /></li>);
				return block.ordered ? <ol key={index} start={block.start}>{items}</ol> : <ul key={index}>{items}</ul>;
			}
		}
	});
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
	const blocks = useMemo(() => parse(text), [text]);
	return <div className={styles.markdown}><Blocks blocks={blocks} /></div>;
});

/** The lead paragraph and the written details. Both render expanded inline so the full answer is always visible. */
function split(reply: string, spoken: string): { lead: Block[]; details: Block[] } {
	const blocks = parse(reply);
	const voice = spoken.trim();
	const trimmed = reply.trim();
	if (voice && voice !== trimmed) {
		const rest = trimmed.startsWith(voice) ? trimmed.slice(voice.length).trimStart() : reply;
		return { lead: parse(voice), details: rest ? parse(rest) : [] };
	}
	const first = blocks.findIndex(block => block.kind !== "heading" && block.kind !== "rule") + 1;
	const separated = /\S[^\S\n]*\n[^\S\n]*\n\s*\S/.test(reply.replace(/\r\n?/g, "\n"));
	if (!first || first === blocks.length || !(separated || reply.length > 260)) return { lead: blocks, details: [] };
	return { lead: blocks.slice(0, first), details: blocks.slice(first) };
}

/** Rook's written words: spoken lead and full written details expanded inline by default, like a Rook card. */
export const Written = memo(function Written({ reply, spoken = "", quiet = false }: {
	reply: string; spoken?: string; quiet?: boolean;
}) {
	const { lead, details } = useMemo(() => split(reply, spoken), [reply, spoken]);
	return <div className={styles.markdown} data-quiet={quiet || undefined}>
		<div className={styles.lead}><Blocks blocks={lead} /></div>
		{details.length > 0 && <div className={styles.details}><Blocks blocks={details} /></div>}
	</div>;
});
