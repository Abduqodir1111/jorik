UPDATE messages
SET
  attachments = json_array(
    json_object(
      'kind', 'share',
      'url', '',
      'name', CASE
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/reel/%'
          OR (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/reels/%'
          THEN 'Reels Instagram'
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/stories/%'
          THEN 'Сторис Instagram'
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/p/%'
          OR (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/tv/%'
          THEN 'Пост Instagram'
        ELSE 'Публикация Instagram'
      END,
      'mime', 'text/html',
      'size', 0,
      'shareType', CASE
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/reel/%'
          OR (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/reels/%'
          THEN 'reel'
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/stories/%'
          THEN 'story'
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/p/%'
          OR (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/tv/%'
          THEN 'post'
        ELSE 'share'
      END,
      'externalUrl', (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1)
    )
  ),
  text = CASE
    WHEN text IN ('Видео', 'Фотография', 'Видео Instagram', 'Фото Instagram') THEN
      CASE
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/reel/%'
          OR (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/reels/%'
          THEN 'Reels Instagram'
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/stories/%'
          THEN 'Сторис Instagram'
        WHEN (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/p/%'
          OR (SELECT s.url FROM instagram_media_sources s WHERE s.message_id = messages.id AND s.media_index = 0 LIMIT 1) LIKE '%/tv/%'
          THEN 'Пост Instagram'
        ELSE 'Публикация Instagram'
      END
    ELSE text
  END
WHERE EXISTS (
  SELECT 1
  FROM instagram_media_sources s
  WHERE s.message_id = messages.id
    AND s.media_index = 0
    AND s.media_id IS NULL
    AND (s.url LIKE 'https://www.instagram.com/%' OR s.url LIKE 'https://instagram.com/%')
)
AND json_valid(attachments)
AND json_array_length(attachments) = 1;

DELETE FROM instagram_media_sources
WHERE media_id IS NULL
  AND (url LIKE 'https://www.instagram.com/%' OR url LIKE 'https://instagram.com/%');
