CREATE TABLE `public_prices` (
	`stripe_product_id` text PRIMARY KEY NOT NULL,
	`prices` text NOT NULL,
	`refreshed_at` text NOT NULL
);
