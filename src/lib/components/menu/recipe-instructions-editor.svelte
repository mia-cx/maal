<script lang="ts">
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import GripVerticalIcon from '@lucide/svelte/icons/grip-vertical';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';

	import * as m from '$lib/paraglide/messages';
	import { glide, leave } from '$lib/components/glide.js';
	import { Button } from '$lib/components/ui/button';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { Input } from '$lib/components/ui/input';
	import { Textarea } from '$lib/components/ui/textarea';
	import type { DraftInstruction } from '$lib/menu/recipe-editor-model';

	/** Numbered steps. Drag one by its handle, type its number, or move it from its menu. */
	let {
		instructionListElement = $bindable(),
		visibleInstructions,
		sortedInstructionCount,
		draggedInstruction,
		instructionDropIndex,
		instructionPositionDrafts,
		startInstructionDrag,
		swapInstructionPosition,
		updateInstructionPositionDraft,
		commitInstructionPosition,
		handleInstructionPositionKeydown,
		updateInstructionText,
		removeInstruction,
		addInstruction
	}: {
		instructionListElement?: HTMLElement;
		visibleInstructions: DraftInstruction[];
		sortedInstructionCount: number;
		draggedInstruction: DraftInstruction | null;
		instructionDropIndex: number;
		instructionPositionDrafts: Record<string, string>;
		startInstructionDrag: (instruction: DraftInstruction, event: PointerEvent) => void;
		swapInstructionPosition: (draftId: string, direction: -1 | 1) => void;
		updateInstructionPositionDraft: (draftId: string, value: string) => void;
		commitInstructionPosition: (draftId: string) => void;
		handleInstructionPositionKeydown: (draftId: string, event: KeyboardEvent) => void;
		updateInstructionText: (draftId: string, value: string) => void;
		removeInstruction: (draftId: string) => void;
		addInstruction: () => void;
	} = $props();

	const headingId = $props.id();

	const move = (draftId: string, direction: -1 | 1) => {
		if (instructionListElement) glide(instructionListElement);
		swapInstructionPosition(draftId, direction);
	};
	const removeRow = (index: number, draftId: string) =>
		instructionListElement &&
		leave(instructionListElement, [instructionListElement.children[index]!], () =>
			removeInstruction(draftId)
		);
</script>

{#snippet dropPlace()}
	<div
		class="h-20 rounded-control border-2 border-dashed border-brand/60"
		data-instruction-drop-place
	></div>
{/snippet}

<section aria-labelledby={headingId} class="grid gap-3">
	<h3 id={headingId} class="text-lg">{m.menu_instructions()}</h3>
	<div bind:this={instructionListElement} role="list" class="@container/steps grid gap-2">
		{#if draggedInstruction && instructionDropIndex === 0}{@render dropPlace()}{/if}
		{#each visibleInstructions as instruction, index (instruction.draftId)}
			<!-- With large text on a phone, the words get a line of their own. -->
			<div
				data-instruction-row
				role="listitem"
				class="grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-start gap-2 @max-[16rem]/steps:grid-cols-[minmax(0,1fr)_2.75rem]"
			>
				<div class="grid justify-items-center @max-[16rem]/steps:grid-cols-[2.75rem_2.75rem]">
					<Input
						type="text"
						inputmode="numeric"
						value={instructionPositionDrafts[instruction.draftId] ?? String(instruction.position)}
						oninput={(event) =>
							updateInstructionPositionDraft(instruction.draftId, event.currentTarget.value)}
						onblur={() => commitInstructionPosition(instruction.draftId)}
						onkeydown={(event) => handleInstructionPositionKeydown(instruction.draftId, event)}
						aria-label={m.menu_instruction_position()}
						class="bg-transparent px-0 text-center font-display text-lg font-bold"
					/>
					<button
						type="button"
						aria-label={m.menu_drag_step({ number: instruction.position })}
						class="grid size-11 cursor-grab touch-none place-items-center rounded-full text-muted-foreground transition-colors hover:bg-field active:cursor-grabbing"
						onpointerdown={(event) => startInstructionDrag(instruction, event)}
					>
						<GripVerticalIcon class="size-4" />
					</button>
				</div>
				<Textarea
					value={instruction.text}
					oninput={(event) => updateInstructionText(instruction.draftId, event.currentTarget.value)}
					aria-label={m.menu_step_text({ number: instruction.position })}
					class="min-h-22 @max-[16rem]/steps:order-last @max-[16rem]/steps:col-span-2"
				/>
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								variant="ghost"
								size="icon"
								class="text-muted-foreground"
								aria-label={m.menu_step_actions({ position: instruction.position })}
							>
								<EllipsisIcon />
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content align="end">
						<DropdownMenu.Item
							disabled={instruction.position === 1}
							onclick={() => move(instruction.draftId, -1)}
						>
							<ArrowUpIcon />
							{m.menu_move_up()}
						</DropdownMenu.Item>
						<DropdownMenu.Item
							disabled={instruction.position === sortedInstructionCount}
							onclick={() => move(instruction.draftId, 1)}
						>
							<ArrowDownIcon />
							{m.menu_move_down()}
						</DropdownMenu.Item>
						<DropdownMenu.Item
							variant="destructive"
							onclick={() => void removeRow(index, instruction.draftId)}
						>
							<Trash2Icon />
							{m.menu_remove()}
						</DropdownMenu.Item>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</div>
			{#if draggedInstruction && instructionDropIndex === index + 1}{@render dropPlace()}{/if}
		{/each}
	</div>
	<div>
		<Button variant="secondary" onclick={addInstruction}>
			<PlusIcon />
			{m.menu_add_step()}
		</Button>
	</div>
</section>
