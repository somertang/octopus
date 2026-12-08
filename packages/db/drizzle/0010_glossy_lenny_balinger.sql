ALTER TABLE `radar_sources` ADD `is_builtin` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `radar_sources` SET `is_builtin` = 1 WHERE `id` IN (
  'src_weibo',
  'src_zhihu',
  'src_baidu',
  'src_douyin',
  'src_toutiao',
  'src_tieba',
  'src_bilibili',
  'src_v2ex',
  'src_github',
  'src_hn',
  'src_juejin',
  'src_rss_36kr',
  'src_rss_huxiu',
  'src_rss_sspai',
  'src_rss_linuxdo_top',
  'src_tophub_weibo',
  'src_twitter_apify'
);