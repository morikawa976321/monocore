from types import SimpleNamespace
from unittest.mock import patch

from fetch_rss import collect_new_rss_articles, entry_categories, feed_problem


def test_entry_categories_splits_tags_and_subject():
    entry = {
        "tags": [{"term": "AI, ソフトウェア"}],
        "dc_subject": "メモ,",
    }
    assert entry_categories(entry) == ["AI", "ソフトウェア", "メモ"]


def entry(slug, tags=None):
    item = {
        "title": slug,
        "link": f"https://gigazine.net/news/{slug}/",
        "published_parsed": (2026, 9, 17, 8, 0, 0, 0, 0, 0),
    }
    if tags is not None:
        item["tags"] = [{"term": tags}]
    return item


def test_collect_new_rss_articles_applies_blacklist_before_ogp():
    feed = SimpleNamespace(
        entries=[
            entry("blocked", "試食"),
            entry("ok", "AI"),
            # カテゴリが1つでもリスト外にあれば残す。
            entry("mixed", "試食, AI"),
            # "*" は全サイトに効く。
            entry("headline", "ヘッドライン"),
            # カテゴリの無い記事はブロックしない。
            entry("untagged"),
            {"title": "ad", "link": "https://gigazine.net/ad/1/", "tags": [{"term": "AI"}]},
        ]
    )
    blacklist = {
        "prefixes": ["https://gigazine.net/ad/"],
        # 他サイトの規則は効かない（効くと "ok" まで消える）。
        "categories": {"Gigazine": ["試食"], "*": ["ヘッドライン"], "GAZ:Log": ["AI"]},
    }

    with patch("fetch_rss.feedparser.parse", return_value=feed):
        with patch("fetch_rss.get_article_image", return_value="https://img/ok.jpg") as ogp:
            articles = collect_new_rss_articles(
                "https://gigazine.net/news/rss_2.0/", "Gigazine", set(), blacklist
            )

    assert [a["title"] for a in articles] == ["ok", "mixed", "untagged"]
    # ブロック対象の OGP は取りに行かない。
    assert ogp.call_count == 3


def _feed(entries=(), **fields):
    return SimpleNamespace(entries=list(entries), get=lambda key, default=None: fields.get(key, default))


def test_feed_problem_names_why_an_empty_feed_failed_without_the_host():
    assert feed_problem(_feed([entry("x")])) is None
    # 記事があれば、bozo(軽微な解析の警告)が付いていても取れている。
    assert feed_problem(_feed([entry("x")], bozo_exception=ValueError("w"))) is None
    assert feed_problem(_feed(bozo_exception=OSError("getaddrinfo failed for secret.example"))) == "OSError"
    assert feed_problem(_feed(status=503)) == "HTTP 503"
    assert feed_problem(_feed(status=200)) == "記事が0件"
    assert feed_problem(_feed()) == "記事が0件"


def test_report_is_called_once_and_a_feed_with_nothing_new_counts_as_fetched():
    got = []
    feed = _feed([entry("old")])
    with patch("fetch_rss.feedparser.parse", return_value=feed):
        # 唯一の記事が既知リンク。新着は無いが、フィードは取れている。
        articles = collect_new_rss_articles(
            "https://gigazine.net/news/rss_2.0/",
            "Gigazine",
            {"https://gigazine.net/news/old/"},
            report=got.append,
        )
    assert articles == []
    assert got == [None]


def test_report_gives_the_reason_when_the_feed_is_empty():
    got = []
    with patch("fetch_rss.feedparser.parse", return_value=_feed(status=404)):
        assert collect_new_rss_articles("https://x.test/feed", "X", set(), report=got.append) == []
    assert got == ["HTTP 404"]


def test_report_gives_the_exception_type_when_parsing_itself_raises():
    got = []
    with patch("fetch_rss.feedparser.parse", side_effect=ConnectionError("https://secret.example/feed")):
        assert collect_new_rss_articles("https://x.test/feed", "X", set(), report=got.append) == []
    assert got == ["ConnectionError"]
