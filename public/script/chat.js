/**
 * JDB-OS // Chat with me — client for the CV agent (POST /api/chat).
 *
 * The backend (api/chat.ts) speaks the Vercel AI SDK "UI message stream"
 * protocol: Server-Sent Events whose `data:` lines are JSON events
 * (start, text-delta, finish, error...). This file is a dependency-free
 * equivalent of `useChat` from @ai-sdk/react.
 *
 * Model output is untrusted: it is HTML-escaped BEFORE the small Markdown
 * renderer runs, and links only allow http(s)/mailto.
 */
document.addEventListener('DOMContentLoaded', () => {
    const view = document.getElementById('view-chat');
    if (!view) return;

    const MAX_INPUT_CHARS = 500; // keep in sync with lib/config.ts → limits.maxInputChars
    const t = (key) => (window.JDB ? window.JDB.t(key) : key);

    const scrollBox = document.getElementById('chat-scroll');
    const intro = document.getElementById('chat-intro');
    const log = document.getElementById('chat-log');
    const statusEl = document.getElementById('chat-status');
    const form = document.getElementById('chat-form');
    const input = document.getElementById('chat-input');
    const sendBtn = document.getElementById('chat-send');
    const stopBtn = document.getElementById('chat-stop');
    const newBtn = document.getElementById('chat-new');
    const counter = document.getElementById('chat-counter');
    const chips = document.querySelectorAll('#chat-chips .chat-chip');

    /** @type {{id: string, role: 'user'|'assistant', parts: {type: 'text', text: string}[], metadata?: any, stopped?: boolean}[]} */
    let messages = [];
    let controller = null;
    let busy = false;
    let lastError = false;

    const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    const textOf = (m) => m.parts.map((p) => p.text).join('');

    // ───────────────────────────── Markdown (safe subset) ─────────────────────────────
    const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    function inline(raw) {
        const slots = [];
        const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
        let s = esc(raw);
        // `code`
        s = s.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${c}</code>`));
        // [text](url) — only http(s) and mailto
        s = s.replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g,
            (_, label, url) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`));
        // bare URLs
        s = s.replace(/https?:\/\/[^\s<)\]]+[^\s<)\].,;:!?]/g,
            (url) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`));
        s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
        s = s.replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1<em>$2</em>');
        return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)]);
    }

    function renderMarkdown(src) {
        const out = [];
        let list = null; // { type: 'ul'|'ol', items: [] }
        let para = [];
        const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
        const flushList = () => {
            if (list) { out.push(`<${list.type}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.type}>`); list = null; }
        };
        for (const line of src.replace(/\r/g, '').split('\n')) {
            const ul = line.match(/^\s*[-*•]\s+(.*)$/);
            const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
            const h = line.match(/^\s*#{1,6}\s+(.*)$/);
            if (ul || ol) {
                flushPara();
                const type = ul ? 'ul' : 'ol';
                if (list && list.type !== type) flushList();
                if (!list) list = { type, items: [] };
                list.items.push((ul || ol)[1]);
            } else if (h) {
                flushPara(); flushList();
                out.push(`<p class="chat-h">${inline(h[1])}</p>`);
            } else if (!line.trim()) {
                flushPara(); flushList();
            } else if (list && /^\s{2,}\S/.test(line)) {
                list.items[list.items.length - 1] += ' ' + line.trim(); // continuation of a list item
            } else {
                flushList();
                para.push(line);
            }
        }
        flushPara(); flushList();
        return out.join('');
    }

    // ───────────────────────────── Rendering ─────────────────────────────
    const nearBottom = () => scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 120;
    const scrollToBottom = (force) => {
        if (force || nearBottom()) scrollBox.scrollTop = scrollBox.scrollHeight;
    };

    function sourceLabel(s) {
        const entry = s.entry ? ' · ' + s.entry.split(/ [|–—] /)[0] : '';
        return s.section + entry;
    }

    function renderMessage(m, isStreaming) {
        const li = document.createElement('li');
        li.dataset.id = m.id;
        if (m.role === 'user') {
            li.className = 'chat-user';
            const prompt = document.createElement('span');
            prompt.className = 'chat-prompt';
            prompt.textContent = 'guest@JDB-OS:~$';
            li.append(prompt, document.createTextNode(textOf(m)));
            return li;
        }
        const notice = !!(m.metadata && m.metadata.notice);
        li.className = 'chat-agent' + (notice ? ' is-notice' : '');
        const label = document.createElement('div');
        label.className = 'chat-agent-label';
        label.textContent = t(notice ? 'chat_notice_label' : 'chat_agent_label');
        const body = document.createElement('div');
        body.className = 'chat-md' + (isStreaming ? ' chat-cursor' : '');
        body.innerHTML = renderMarkdown(textOf(m)) + (m.stopped ? `<p class="chat-stopped">${esc(t('chat_stopped'))}</p>` : '');
        li.append(label, body);

        const sources = m.metadata && m.metadata.sources;
        if (!isStreaming && !notice && Array.isArray(sources) && sources.length && textOf(m)) {
            const wrap = document.createElement('div');
            wrap.className = 'chat-sources';
            const lab = document.createElement('span');
            lab.className = 'chat-sources-label';
            lab.textContent = t('chat_sources') + ':';
            wrap.append(lab);
            sources.forEach((s) => {
                const chip = document.createElement('span');
                chip.className = 'chat-source';
                chip.title = s.entry || s.section;
                const text = document.createElement('span');
                text.className = 'label';
                text.textContent = sourceLabel(s);
                chip.append(text);
                const score = document.createElement('span');
                score.className = 'score';
                score.textContent = Number(s.score).toFixed(2);
                chip.append(score);
                wrap.append(chip);
            });
            li.append(wrap);
        }
        return li;
    }

    function renderAll() {
        log.innerHTML = '';
        intro.hidden = messages.length > 0;
        const last = messages[messages.length - 1];
        messages.forEach((m) => {
            const streaming = busy && m === last && m.role === 'assistant';
            if (streaming && !textOf(m)) return; // the loader stands in until the first token
            log.append(renderMessage(m, streaming));
        });
        if (busy && last && last.role === 'assistant' && !textOf(last)) {
            const li = document.createElement('li');
            li.className = 'chat-loading';
            li.innerHTML = `<span class="material-symbols-outlined text-[16px] text-primary-fixed-dim animate-spin">progress_activity</span><span class="chat-cursor">${esc(t('chat_searching'))}</span>`;
            log.append(li);
        }
        if (lastError) {
            const li = document.createElement('li');
            li.className = 'chat-error';
            li.setAttribute('role', 'alert');
            const span = document.createElement('span');
            span.textContent = t('chat_error');
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.innerHTML = `<span class="material-symbols-outlined text-[16px]">refresh</span>${esc(t('chat_retry'))}`;
            retry.addEventListener('click', regenerate);
            li.append(span, retry);
            log.append(li);
        }
        syncControls();
    }

    /** During streaming only the last bubble changes: patch it instead of re-rendering everything. */
    function patchLast() {
        const last = messages[messages.length - 1];
        const el = log.querySelector(`li[data-id="${CSS.escape(last.id)}"]`);
        if (!el) { renderAll(); return; }
        el.replaceWith(renderMessage(last, busy));
    }

    function syncControls() {
        const len = input.value.length;
        sendBtn.disabled = busy || !input.value.trim();
        sendBtn.classList.toggle('hidden', busy);
        stopBtn.classList.toggle('hidden', !busy);
        newBtn.classList.toggle('hidden', messages.length === 0);
        chips.forEach((c) => { c.disabled = busy; });
        const showCounter = len > MAX_INPUT_CHARS * 0.8;
        counter.classList.toggle('hidden', !showCounter);
        counter.textContent = `${len}/${MAX_INPUT_CHARS}`;
        counter.style.color = len >= MAX_INPUT_CHARS ? '#ffb2b8' : '';
    }

    function autosize() {
        if (CSS.supports('field-sizing', 'content')) return;
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 128) + 'px';
    }

    // ───────────────────────────── Networking ─────────────────────────────
    /** History sent to the server: text-only user/assistant messages (the server sanitizes it again). */
    const wireHistory = () => messages.map(({ id, role, parts, metadata }) => ({ id, role, parts, ...(metadata ? { metadata } : {}) }));

    async function streamReply() {
        const assistant = { id: uid(), role: 'assistant', parts: [{ type: 'text', text: '' }], metadata: {} };
        const history = wireHistory();
        messages.push(assistant);
        busy = true;
        lastError = false;
        controller = new AbortController();
        renderAll();
        scrollToBottom(true);
        statusEl.textContent = t('chat_searching');

        try {
            const res = await fetch('/api/chat', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ messages: history }),
                signal: controller.signal,
            });
            if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);

            const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
            let buffer = '';
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += value;
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines) {
                    if (!line.startsWith('data:')) continue;
                    const data = line.slice(5).trim();
                    if (!data || data === '[DONE]') continue;
                    let ev;
                    try { ev = JSON.parse(data); } catch { continue; }
                    if (ev.messageMetadata) assistant.metadata = { ...assistant.metadata, ...ev.messageMetadata };
                    if (ev.type === 'text-delta' && typeof ev.delta === 'string') {
                        assistant.parts[0].text += ev.delta;
                        patchLast();
                        scrollToBottom();
                    } else if (ev.type === 'error') {
                        // The server already maps errors to a reviewed, user-facing notice.
                        assistant.parts[0].text = ev.errorText || t('chat_error');
                        assistant.metadata = { ...assistant.metadata, notice: true };
                    }
                }
            }
            if (!textOf(assistant)) throw new Error('empty response');
        } catch (err) {
            if (err && err.name === 'AbortError') {
                if (textOf(assistant)) assistant.stopped = true;
                else messages.pop();
            } else {
                console.error('[chat]', err);
                messages.pop();
                lastError = true;
            }
        } finally {
            busy = false;
            controller = null;
            statusEl.textContent = '';
            renderAll();
            scrollToBottom();
        }
    }

    function send(text) {
        const value = (text || '').trim();
        if (!value || busy) return;
        messages.push({ id: uid(), role: 'user', parts: [{ type: 'text', text: value.slice(0, MAX_INPUT_CHARS) }] });
        input.value = '';
        autosize();
        streamReply();
    }

    /** Retry after a network failure: re-send the same history (its last message is the user's question). */
    function regenerate() {
        if (busy) return;
        const last = messages[messages.length - 1];
        if (!last || last.role !== 'user') { lastError = false; renderAll(); return; }
        streamReply();
    }

    function resetChat() {
        if (controller) controller.abort();
        messages = [];
        lastError = false;
        busy = false;
        renderAll();
        input.focus();
    }

    // ───────────────────────────── Events ─────────────────────────────
    form.addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });
    input.addEventListener('keydown', (e) => {
        // Enter sends, Shift+Enter adds a line (on touch keyboards Enter just adds a line).
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !window.matchMedia('(pointer: coarse)').matches) {
            e.preventDefault();
            send(input.value);
        }
    });
    input.addEventListener('input', () => { autosize(); syncControls(); });
    input.addEventListener('focus', () => document.body.classList.add('chat-typing'));
    input.addEventListener('blur', () => document.body.classList.remove('chat-typing'));
    stopBtn.addEventListener('click', () => { if (controller) controller.abort(); });
    newBtn.addEventListener('click', resetChat);
    chips.forEach((chip) => chip.addEventListener('click', () => send(chip.textContent)));

    // Labels inside rendered messages follow the site language.
    document.addEventListener('jdb:langchange', () => { if (!busy) renderAll(); });
    // Focus the input when the chat view opens on desktop (not on touch: it would pop the keyboard).
    document.addEventListener('jdb:viewchange', (e) => {
        if (e.detail.viewId === 'view-chat' && !window.matchMedia('(pointer: coarse)').matches) {
            setTimeout(() => input.focus(), 50);
        }
    });

    // Terminal integration: `ask <question>`
    window.JDBChat = { ask: (q) => send(q) };

    renderAll();
});
