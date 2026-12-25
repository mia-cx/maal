<script lang="ts" module>
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';
	import { type VariantProps, tv } from 'tailwind-variants';

	export const buttonVariants = tv({
		base: "group/button inline-flex max-w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-center leading-tight font-semibold wrap-anywhere transition-colors select-none disabled:pointer-events-none aria-disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
		variants: {
			variant: {
				/** The one main action of a screen. */
				default:
					'bg-brand text-white hover:bg-brand/90 disabled:bg-muted disabled:text-muted-foreground',
				secondary:
					'bg-field text-foreground hover:bg-field-hover aria-expanded:bg-field-hover disabled:text-muted-foreground',
				ghost:
					'hover:bg-field aria-expanded:bg-field disabled:text-muted-foreground disabled:opacity-60',
				destructive:
					'bg-destructive/10 text-destructive hover:bg-destructive/15 disabled:opacity-50 dark:bg-destructive/15 dark:hover:bg-destructive/20',
				link: 'text-foreground underline underline-offset-4 hover:decoration-2'
			},
			size: {
				/** Grows when its words need a second line, as with large text on a phone. */
				default: 'min-h-11 px-[min(1.25rem,6vw)] py-1.5 text-[0.9375rem]',
				/** The same pill for the public pages' header. */
				lg: 'min-h-11 px-[min(1.25rem,6vw)] py-1.5 text-[0.9375rem]',
				/** Beside a row's text. A finger still gets 44px. */
				sm: 'touch-target min-h-9 px-[min(1rem,5vw)] py-1 text-sm',
				icon: "size-11 [&_svg:not([class*='size-'])]:size-5",
				'icon-sm': 'touch-target size-9'
			}
		},
		defaultVariants: {
			variant: 'default',
			size: 'default'
		}
	});

	export type ButtonVariant = VariantProps<typeof buttonVariants>['variant'];
	export type ButtonSize = VariantProps<typeof buttonVariants>['size'];

	export type ButtonProps = WithElementRef<HTMLButtonAttributes> &
		WithElementRef<HTMLAnchorAttributes> & {
			variant?: ButtonVariant;
			size?: ButtonSize;
		};
</script>

<script lang="ts">
	let {
		class: className,
		variant = 'default',
		size = 'default',
		ref = $bindable(null),
		href = undefined,
		type = 'button',
		disabled,
		children,
		...restProps
	}: ButtonProps = $props();
</script>

{#if href}
	<!-- eslint-disable svelte/no-navigation-without-resolve -->
	<a
		bind:this={ref}
		data-slot="button"
		class={cn(buttonVariants({ variant, size }), className)}
		href={disabled ? undefined : href}
		aria-disabled={disabled}
		role={disabled ? 'link' : undefined}
		tabindex={disabled ? -1 : undefined}
		{...restProps}
	>
		{@render children?.()}
	</a>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
{:else}
	<button
		bind:this={ref}
		data-slot="button"
		class={cn(buttonVariants({ variant, size }), className)}
		{type}
		{disabled}
		{...restProps}
	>
		{@render children?.()}
	</button>
{/if}
