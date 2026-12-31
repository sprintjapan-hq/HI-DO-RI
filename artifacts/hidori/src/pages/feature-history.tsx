import { useEffect, useState } from "react";
import { ArrowLeft, CalendarDays, Clock3, History } from "lucide-react";
import { Link } from "wouter";

import { Layout } from "@/components/layout";
import {
  toReleaseCard,
  type PublishedRelease,
  type ReleaseCard,
} from "@/lib/release-history";

const releases: ReleaseCard[] = [
  {
    version: "v1.4.2",
    date: "2026年XX月XX日",
    time: "XX:XX",
    title: "新しい出欠表が作られたら、運営にSlackで通知",
    features: [
      "新しい出欠表が作られたら、運営者にSlackで通知する",
      "通知する内容はイベント名、候補日の数、作成日時（日本時間）など。主催者や参加者の名前・連絡先、合言葉、共有URLは通知しない",
      "通知を送れなかった場合も、出欠表の作成はそのまま完了する",
    ],
  },
  {
    version: "v1.4.1",
    date: "2026年12月10日",
    time: "18:15",
    title: "詳細文のURLを自動でリンクにし、別タブで開く",
    features: [
      "共有ページの詳細文に書いたURL（http:// または https://）を、自動でクリックできるリンクにする",
      "リンクを押すと別のタブで開く",
      "住所のすぐ後ろに空白なしでURLが続いていても、URLの部分だけをリンクにする",
    ],
  },
  {
    version: "v1.4",
    date: "2026年12月10日",
    time: "17:20",
    title: "出欠表に合言葉を付けられるようにし、締切後に回答をCSVでダウンロードできるようにした",
    features: [
      "主催者が出欠表ごとに合言葉（4〜32文字）を設定できる（任意）",
      "合言葉を設定した出欠表は、合言葉を入力した人だけが内容を見たり回答したりできる",
      "主催者は合言葉を入れずに見られる",
      "すでに作った出欠表にも、あとから合言葉を付けたり、変えたり、外したりできる（締切後も設定できる）",
      "合言葉を変えたり外したりすると、それまで入力していた人は、次に開いたときにまた入力が必要になる",
      "締切後に、主催者が回答をCSVでダウンロードできる",
      "CSVには名前・参加可否（○△×）・コメント・回答日時が含まれ、Excelで開いても文字化けしない形式",
      "締切時刻で閉じて未確定のときに、回答一覧から候補日の列がすべて消える不具合を修正",
      "SafariやiPhoneで、名前の変換を確定するEnterを押すと回答が意図せず送信され、名前欄が空になる不具合を修正（名前欄のEnterでは送信しない）",
      "回答ページに、気になる点を追加機能リクエストから送れる案内を表示",
    ],
  },
  {
    version: "v1.3",
    date: "2026年12月10日",
    time: "13:50",
    title: "出欠表の一番上に、イベントのバナー画像を表示できるようにした",
    features: [
      "作成・編集画面からバナー画像を1枚設定できる（作成時はプレビューで確認できる）",
      "共有ページの一番上にバナー画像を表示し、日程確定後も表示される",
      "画像の差し替え・削除にも対応（日程の確定後も変更できる）。設定しない場合は標準の画像を表示",
      "候補日が1つだけでも出欠表を作れる（参加できるかだけを集めたいときに）",
      "回答締切に無効な日時（年が6桁など）を入れると作成画面が落ちる不具合を修正",
    ],
  },
  {
    version: "v1.1",
    date: "2026年11月26日",
    time: "15:55",
    title: "日程が確定したあとも、参加者の○△×を確認できるようにした",
    features: [
      "日程確定後の共有ページで、確定した候補日への各参加者の回答（○・△・×）を表示",
      "確定カードに「○ N人・△ N人・× N人」の集計と、○をつけた参加者名を表示",
      "確定後は回答の変更フォームを非表示にし、確定した候補日の列のみを表示",
      "日付範囲の指定で、後半の日が候補から欠ける不具合を修正",
      "手動で追加した候補日の日時を保存し、Googleカレンダー連携を改善",
    ],
  },
  {
    version: "v1.0",
    date: "2026年11月14日",
    time: "16:17",
    title: "確定した日時を参加者が自分のカレンダーに追加できるようにした",
    features: [
      "確定後の共有ページから、HI-DO-RIにログインせずにGoogleカレンダーへ予定を追加できる",
      "同じ確定日時を、iPhoneやOutlook向けの.icsファイルとして保存できる",
      "開催日が確定するまでは、カレンダーへ追加する操作を出さない",
    ],
  },
  {
    version: "v0.9",
    date: "2026年11月5日",
    time: "19:40",
    title: "アクセス解析を日本時間の期間で絞り込めるようにした",
    features: [
      "運営用のアクセス解析で、開始日と終了日（日本時間の暦日）を指定して件数を見られる",
      "「昨日」で、画面を開いた時点の日本時間の前日だけに絞れる",
      "期間を指定しないときは、これまでどおり累計を表示する",
    ],
  },
  {
    version: "v0.8",
    date: "2026年10月28日",
    time: "19:00",
    title: "Googleカレンダー接続の維持強化とSlack共有用テキスト一括コピー",
    features: [
      "Googleカレンダーの権限が認可済みなら、再ログイン時や画面表示時にGoogle同意画面へ飛ばず自動で接続状態を復元",
      "マイページでもGoogleカレンダーの連携状態の確認・ワンクリック接続が可能に",
      "出欠表ページに、Slackやチャットへそのまま貼れる「案内文と候補日をコピー」ボタンを追加",
      "開催日確定後に、確定した日時と共有URLをまとめてコピーできる「確定日時をコピー」ボタンを追加",
      "日本語での候補日生成で「11月の平日」「今月末まで」などの月単位・月末指定に対応",
    ],
  },
  {
    version: "v0.7",
    date: "2026年10月28日",
    time: "18:00",
    title: "候補日の削除・出欠の変更とGoogleカレンダー仮予定の連動を強化",
    features: [
      "主催者がイベント編集画面から既存の候補日を削除できる機能を追加",
      "候補日を削除した際、Googleカレンダー上の対応する仮予定も自動で削除",
      "イベント編集画面で主催者自身の出欠（○・△・×）とコメントを登録・更新可能に改善",
      "出欠表の回答一覧から、送信済みの回答とコメントを後から変更できる機能を追加",
      "後から追加された候補日に対し、既存の回答者を自動で×にせず未回答（―）として保持",
      "「10月20日から25日の間」のような年なしの日付範囲を現在の年で正しく解釈",
    ],
  },
  {
    version: "v0.6",
    date: "2026年9月12日",
    time: "18:15",
    title: "日本語条件からの候補日時生成を強化",
    features: [
      "年付きの日付範囲（例: 2026/9/18-9/22）を正しく解釈",
      "「午後」「午前」「夜」だけの指定でも時間帯を適用",
      "コロン付きの時刻範囲（例: 13:00-15:00）を正しく解釈",
      "「○月○日から○日の間」形式の日付範囲に対応",
      "条件が取れないときに意図と違う 30日デフォルトへ落ちにくく改善",
    ],
  },
  {
    version: "v0.5",
    date: "2026年9月7日",
    time: "19:27",
    title: "Googleカレンダー連携の日程調整フローを完成",
    features: [
      "指定期間・曜日・時間帯・所要時間を組み合わせた日本語条件から候補日時を生成",
      "接続した主催者のデフォルトカレンダーを参照し、予定と重なる候補を除外",
      "出欠表の作成時、採用したすべての候補日時をGoogleカレンダーへ仮予定として登録",
      "開催日の確定時、候補の仮予定をすべて削除して確定日時だけを正式予定として登録",
      "Googleの一時障害から自動復旧し、再試行しても予定が重複しないよう改善",
      "Googleの権限切れを検知し、一般エラーではなく再接続案内を表示",
    ],
  },
  {
    version: "v0.4",
    date: "2026年9月5日",
    time: "11:35",
    title: "Googleカレンダー連携と候補日の自動生成",
    features: [
      "主催者のGoogleカレンダーから予定の入っていない時間を確認",
      "「平日の夜7時以降で2時間」のような日本語条件から候補日を自動生成",
      "開催日確定後にGoogleカレンダーへ予定を登録",
      "開発工程の節目と完了を運営用Slackチャンネルへ通知",
      "完了時のリリース情報を機能追加履歴へ自動掲載",
    ],
  },
  {
    version: "v0.3",
    date: "2026年9月4日",
    time: "12:45",
    title: "ご要望受付と機能追加履歴を公開",
    features: [
      "追加機能リクエスト・相談フォームを追加",
      "送信されたご要望をSlackへ通知",
      "Slackが一時停止しても受付内容が失われない保存・再通知機能を追加",
      "未通知のリクエストを運営者が確認できる管理機能を追加",
      "機能追加履歴ページを新設",
      "全画面のフッターからリクエストと履歴ページへ移動できるリンクを追加",
    ],
  },
  {
    version: "v0.2",
    date: "2026年9月4日",
    time: "10:22",
    title: "主催者向けイベント管理を強化",
    features: [
      "主催者アカウントに紐づくマイページを追加",
      "作成したイベントを別の端末から確認できるイベント履歴を追加",
      "イベントのタイトルと詳細文を編集できる機能を追加",
      "既存の回答を保持したまま候補日を追加できる機能を追加",
      "主催者本人は共有URLからイベントを管理できるように改善",
      "回答確認から編集・開催日確定へ進みやすいよう主催者メニューを画面下部へ移動",
    ],
  },
  {
    version: "v0.1",
    date: "2026年9月3日",
    time: "23:51",
    title: "HI-DO-RI 初回リリース",
    features: [
      "主催者が候補日を登録して日程調整イベントを作成",
      "共有URLを知っている参加者がログインなしで○・△・×を回答",
      "参加者全員の回答状況を一覧で確認",
      "主催者による開催日の確定",
      "回答期限の設定と、期限終了後の回答受付停止",
      "ライトモード・ダークモードの切り替え",
    ],
  },
];

export default function FeatureHistory() {
  const [automaticReleases, setAutomaticReleases] = useState<ReleaseCard[]>([]);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = "機能追加履歴 | HI-DO-RI";
    return () => { document.title = previousTitle; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/feature-requests/releases", { signal: controller.signal })
      .then((response) => response.ok ? response.json() : [])
      .then((items: PublishedRelease[]) => setAutomaticReleases(items.map(toReleaseCard)))
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.error("リリース情報を取得できませんでした", error);
      });
    return () => controller.abort();
  }, []);

  return (
    <Layout>
      <div className="mx-auto w-full max-w-2xl">
        <Link
          href="/"
          className="mb-8 inline-flex items-center gap-2 text-sm font-medium text-muted-foreground transition-colors hover:text-primary"
        >
          <ArrowLeft className="h-4 w-4" />
          トップへ戻る
        </Link>

        <div className="mb-8">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
            <History className="h-3.5 w-3.5" />
            Release notes
          </div>
          <h1 className="font-serif text-3xl font-bold sm:text-4xl">機能追加履歴</h1>
          <p className="mt-4 text-sm leading-relaxed text-muted-foreground sm:text-base">
            HI-DO-RIに追加された機能や改善内容をお知らせします。
          </p>
        </div>

        <div className="space-y-6">
          {[...automaticReleases, ...releases].map((release) => (
            <article key={release.version} className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-xl shadow-black/5">
              <div className="border-b border-border/70 bg-primary/5 p-6 sm:p-8">
                <div className="flex items-center justify-between gap-4">
                  <span className="rounded-full bg-primary px-3 py-1 text-xs font-bold tracking-wider text-primary-foreground">
                    {release.version}
                  </span>
                  <div className="flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <CalendarDays className="h-3.5 w-3.5" />
                      {release.date}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Clock3 className="h-3.5 w-3.5" />
                      {release.time}
                    </span>
                  </div>
                </div>
                <h2 className="mt-5 font-serif text-2xl font-bold">{release.title}</h2>
              </div>

              <div className="p-6 sm:p-8">
                <ul className="space-y-3">
                  {release.features.map((feature) => (
                    <li key={feature} className="flex gap-3 text-sm leading-relaxed text-foreground/90">
                      <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </article>
          ))}
        </div>
      </div>
    </Layout>
  );
}