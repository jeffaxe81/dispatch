CREATE TABLE `gps_cluster_ingress_quota` (
  `id` int NOT NULL,
  `window_started_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `reserved_count` int NOT NULL DEFAULT 0,
  CONSTRAINT `gps_cluster_ingress_quota_id` PRIMARY KEY (`id`),
  CONSTRAINT `gps_cluster_ingress_singleton` CHECK (`id` = 1),
  CONSTRAINT `gps_cluster_ingress_count` CHECK (`reserved_count` >= 0)
);
