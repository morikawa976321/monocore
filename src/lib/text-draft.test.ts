import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TextDraft, type StoredText, type TextStore } from './text-draft';

/** 版を条件に書く1行の DB。ほかの端末の書き込みは put、応答の遅れ・喪失は onWrite で起こす。 */
class FakeRow implements TextStore {
    stored: StoredText;
    writeCalls = 0;
    onWrite: (land: () => string | null) => Promise<string | null> = async (land) => land();
    private clock = 0;

    constructor(text: string | null) {
        this.stored = text === null ? { text: '', version: null } : { text, version: 'v0' };
    }

    put(text: string): string {
        const version = `v${++this.clock}`;
        this.stored = { text, version };
        return version;
    }

    write = (text: string, version: string | null) => {
        this.writeCalls += 1;
        return this.onWrite(() => (version === this.stored.version ? this.put(text) : null));
    };

    read = async () => this.stored;
}

function open(row: FakeRow): TextDraft {
    const draft = new TextDraft(row, () => {});
    draft.receive(row.stored, draft.savedCount);
    return draft;
}

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe('古い画面', () => {
    it('編集していなければ、保存を呼んでも書かない', async () => {
        const row = new FakeRow('消す前');
        const stale = open(row);
        row.put('消した後');
        await stale.save();
        expect(row.writeCalls).toBe(0);
        expect(row.stored.text).toBe('消した後');
    });

    it('編集しても上書きせず競合になり、打った内容は残り、選ばれるまで二度と書かない', async () => {
        const row = new FakeRow('元');
        const stale = open(row);
        row.put('別の端末');
        stale.edit('元+手元');
        await stale.save();
        expect(row.stored.text).toBe('別の端末');
        expect(stale).toMatchObject({ text: '元+手元', hasConflict: true, hasUnsaved: true });

        const calls = row.writeCalls;
        stale.edit('元+手元+続き');
        await stale.save();
        await stale.save();
        expect(row.writeCalls).toBe(calls);
        expect(stale.text).toBe('元+手元+続き');
    });

    it('読み込めていない欄に打っても、既にある行を消さない', async () => {
        const row = new FakeRow('既にある内容');
        const draft = new TextDraft(row, () => {});
        draft.edit('打った');
        await draft.save();
        expect(row.stored.text).toBe('既にある内容');
        expect(draft.hasConflict).toBe(true);
    });
});

describe('競合のあと', () => {
    async function conflicted() {
        const row = new FakeRow('元');
        const draft = open(row);
        row.put('別の端末');
        draft.edit('手元');
        await draft.save();
        return { row, draft };
    }

    it('上書きを選ぶと手元の内容で保存し、以後は普通に保存できる', async () => {
        const { row, draft } = await conflicted();
        await draft.overwrite();
        expect(row.stored.text).toBe('手元');
        expect(draft).toMatchObject({ hasConflict: false, hasUnsaved: false });
        draft.edit('手元2');
        await draft.save();
        expect(row.stored.text).toBe('手元2');
    });

    it('上書きを選ぶ前にまた変わっていたら、消さずにもう一度競合にする', async () => {
        const { row, draft } = await conflicted();
        row.put('さらに別の端末');
        await draft.overwrite();
        expect(row.stored.text).toBe('さらに別の端末');
        expect(draft).toMatchObject({ text: '手元', hasConflict: true });
    });

    it('最新を選ぶと、その時点の DB の内容になり、以後は普通に保存できる', async () => {
        const { row, draft } = await conflicted();
        row.put('さらに別の端末');
        expect(await draft.loadLatest()).toBe(true);
        expect(draft).toMatchObject({ text: 'さらに別の端末', hasConflict: false, hasUnsaved: false });
        draft.edit('続き');
        await draft.save();
        expect(row.stored.text).toBe('続き');
    });

    it('最新を読めなければ、手元の内容も競合もそのまま残す', async () => {
        const { row, draft } = await conflicted();
        row.read = () => Promise.reject(new Error('offline'));
        expect(await draft.loadLatest()).toBe(false);
        expect(draft).toMatchObject({ text: '手元', hasConflict: true });
    });
});

describe('1つの画面での保存', () => {
    it('保存の途中に打ち続けて次の保存が重なっても、自分どうしは競合せず最後の内容が残る', async () => {
        const row = new FakeRow('');
        row.onWrite = async (land) => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return land();
        };
        const draft = open(row);
        const saves = ['a', 'ab', 'abc'].map((text) => {
            draft.edit(text);
            return draft.save();
        });
        await saves[0];
        draft.edit('abcd');
        await Promise.all([...saves, draft.save()]);
        expect(row.stored.text).toBe('abcd');
        expect(draft).toMatchObject({ hasConflict: false, hasUnsaved: false });
    });

    it('行がまだ無ければ作る', async () => {
        const row = new FakeRow(null);
        const draft = open(row);
        draft.edit('最初のメモ');
        await draft.save();
        expect(row.stored.text).toBe('最初のメモ');
        expect(draft.hasUnsaved).toBe(false);
    });

    it('失敗した保存は未保存のまま残り、次の保存で届く', async () => {
        const row = new FakeRow('元');
        const draft = open(row);
        row.onWrite = () => Promise.reject(new Error('offline'));
        draft.edit('手元');
        await draft.save();
        expect(draft).toMatchObject({ hasFailed: true, hasUnsaved: true, hasConflict: false });

        row.onWrite = async (land) => land();
        await draft.save();
        expect(row.stored.text).toBe('手元');
        expect(draft).toMatchObject({ hasFailed: false, hasUnsaved: false });
    });

    // スマホで画面を閉じた瞬間の保存など。DB には入ったのに応答だけが届かない。
    it.each(['手元', '手元+続き'])('応答だけが失われた自分の保存は、次の保存(%s)で競合にしない', async (next) => {
        const row = new FakeRow('元');
        const draft = open(row);
        row.onWrite = async (land) => {
            land();
            throw new Error('応答が届かない');
        };
        draft.edit('手元');
        await draft.save();
        row.onWrite = async (land) => land();
        draft.edit(next);
        await draft.save();
        expect(row.stored.text).toBe(next);
        expect(draft).toMatchObject({ hasConflict: false, hasUnsaved: false });
    });
});

describe('読み込みの反映', () => {
    it('未保存の編集がある間に届いた内容では置き換えない', () => {
        const row = new FakeRow('元');
        const draft = open(row);
        draft.edit('編集中');
        draft.receive({ text: 'サーバー値', version: 'v9' }, draft.savedCount);
        expect(draft).toMatchObject({ text: '編集中', loadedVersion: 'v0' });
    });

    it('読み込みの間に保存が済んでいたら、保存前の古い内容に戻さない', async () => {
        const row = new FakeRow('元');
        const draft = open(row);
        const before = { stored: row.stored, savedCount: draft.savedCount };
        draft.edit('手元');
        await draft.save();
        draft.receive(before.stored, before.savedCount);
        expect(draft.text).toBe('手元');
        draft.edit('手元2');
        await draft.save();
        expect(row.stored.text).toBe('手元2');
    });
});
