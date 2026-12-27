/**
 * 1つの欄(inbox の本文、ある日のメモ)の手元の本文と、その保存。
 *
 * 全文を丸ごと書き戻す欄なので、開いたままの古い画面が保存すると、ほかの端末や AI が書いた内容が消える
 * (2026-12-28 に inbox で起きた: 編集せずにパネルを閉じただけで、18秒前に消した行が全部戻った)。そこで
 * 読み込んだときの版(updated_at)を条件に書き、違っていたら書かずに競合として止める。打った内容は手元に残し、
 * どちらを残すかは人が選ぶ(overwrite / loadLatest)。
 *
 * 競合したら選ばれるまで一切保存しない。同じ版のまま試し直しても解消しない保存を無人で続けると DB を
 * 飽和させる(docs/database.md の 40001 リトライストーム)。
 */

/** DB にある本文。行が無ければ version は null(本文は空)。 */
export type StoredText = { text: string; version: string | null };

export type TextStore = {
    /**
     * DB の版が version のときだけ text を書き、新しい版を返す。違っていれば書かずに null を返す。
     * version が null なら、行が無いときだけ作る。通信や権限の失敗は例外にする。
     */
    write: (text: string, version: string | null) => Promise<string | null>;
    /** 失敗は例外にする。 */
    read: () => Promise<StoredText>;
};

export class TextDraft {
    private currentText = '';
    private version: string | null = null;
    private unsaved = false;
    private conflict: StoredText | null = null;
    private failed = false;
    private saves = 0;
    /** 失敗した保存の本文。応答だけが失われて DB には入っていることがあり、それを競合と見なさないために持つ。 */
    private readonly unsettledTexts = new Set<string>();
    private queue: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly store: TextStore,
        private readonly onChange: () => void,
    ) {}

    get text(): string {
        return this.currentText;
    }

    /** 手元の本文が DB のどの版か。 */
    get loadedVersion(): string | null {
        return this.version;
    }

    get hasUnsaved(): boolean {
        return this.unsaved;
    }

    get hasConflict(): boolean {
        return this.conflict !== null;
    }

    /** 最後の保存が通信などで失敗したまま。次の save で試し直す。 */
    get hasFailed(): boolean {
        return this.failed;
    }

    /** 保存が済んだ回数。読み込みの前に控えて receive に渡す。 */
    get savedCount(): number {
        return this.saves;
    }

    edit(text: string): void {
        this.currentText = text;
        this.unsaved = true;
        this.onChange();
    }

    /**
     * DB から読んだ内容を反映する。未保存の編集があるとき(保存中・競合中を含む)と、読み込みの間に保存が済んだ
     * とき(読んだ内容のほうが古いことがある)は反映しない。
     */
    receive(stored: StoredText, savedCountBeforeRead: number): void {
        if (this.unsaved || this.saves !== savedCountBeforeRead) return;
        this.currentText = stored.text;
        this.version = stored.version;
        this.onChange();
    }

    /**
     * 未保存の編集があれば保存する。編集していなければ何も書かない。前の保存が終わってから次を始めるので、続けて
     * 打ったときの自分の保存どうしは競合しない。
     */
    save(): Promise<void> {
        return this.enqueue(async () => {
            if (!this.unsaved || this.conflict) return;
            await this.writeCurrentText();
        });
    }

    /** 競合: DB の内容を、手元の本文で置き換える。競合を知った後にまた変わっていたら、もう一度競合になる。 */
    overwrite(): Promise<void> {
        if (!this.conflict) return Promise.resolve();
        this.version = this.conflict.version;
        this.conflict = null;
        this.onChange();
        return this.save();
    }

    /** 競合: 手元の編集を捨てて、DB の内容に置き換える。読めなければ false(競合のまま)。 */
    loadLatest(): Promise<boolean> {
        return this.enqueue(async () => {
            if (!this.conflict) return true;
            try {
                const latest = await this.store.read();
                this.currentText = latest.text;
                this.conflict = null;
                this.settle(latest.text, latest.version);
                return true;
            } catch (error) {
                console.error('最新の内容の読み込みに失敗しました', error);
                return false;
            }
        });
    }

    private enqueue<T>(task: () => Promise<T>): Promise<T> {
        const result = this.queue.then(task);
        this.queue = result.catch(() => undefined);
        return result;
    }

    private async writeCurrentText(): Promise<void> {
        const text = this.currentText;
        let version = this.version;
        try {
            for (;;) {
                const written = await this.store.write(text, version);
                if (written !== null) return this.settle(text, written);
                const stored = await this.store.read();
                if (stored.version !== null && stored.text === text) return this.settle(text, stored.version);
                // DB にあるのが応答の失われた自分の保存なら、その続きとして書き直す。使った本文は控えから消すので必ず終わる。
                if (stored.version === null || !this.unsettledTexts.delete(stored.text)) {
                    this.conflict = stored;
                    this.failed = false;
                    this.onChange();
                    return;
                }
                version = stored.version;
            }
        } catch (error) {
            console.error('保存に失敗しました', error);
            this.unsettledTexts.add(text);
            this.failed = true;
            this.onChange();
        }
    }

    /** 手元の版を、savedText が入っている DB の版にそろえる。待つ間に続きを打っていれば未保存のまま残す。 */
    private settle(savedText: string, version: string | null): void {
        this.version = version;
        this.saves += 1;
        this.unsettledTexts.clear();
        this.failed = false;
        this.unsaved = this.currentText !== savedText;
        this.onChange();
    }
}
