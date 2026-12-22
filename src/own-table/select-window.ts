import { type App, ButtonComponent, ExtraButtonComponent, Menu, Modal, Setting, TextComponent } from 'obsidian';
import { type EditedValue, type ListEdit, newValue, type Problem, problemWith } from './select-edit';
import { colorOf, OBSIDIAN_COLORS, type SelectKind } from '../editor/select-mark';
import { swatchIcon } from './formatting';

/**
 * The window that makes and edits a column's select list (BMT-209), from the right-click menu's Column items and the
 * commands: single or multi-select, and the list's values, each with its color, renamed, moved, taken out and added.
 * Nothing is written until OK. What it starts with and what it writes are worked out in select-edit.ts, and the write
 * itself is the caller's.
 */

const PROBLEMS: Record<Problem, string> = {
	empty: 'Type a name, or remove this value.',
	comma: "A value can't hold a comma, which separates values.",
	semicolon: "A value can't hold a semicolon, which separates a column's settings.",
	twice: 'This value is already on the list.',
	color: 'Use a color name, such as teal, or a hex value, such as #3b82f6.',
	text: "A list can't hold this text.",
};

const named = (color: string): boolean => (OBSIDIAN_COLORS as readonly string[]).includes(color);
const titled = (color: string): string => color.charAt(0).toUpperCase() + color.slice(1);

/** A value's row in the window. */
interface Row {
	el: HTMLElement;
	name: TextComponent;
	/** The field for a color beyond Obsidian's eight, shown for one. */
	color: TextComponent;
	swatch: HTMLElement;
	up: ExtraButtonComponent;
	down: ExtraButtonComponent;
	remove: ExtraButtonComponent;
	problem: HTMLElement;
}

export interface SelectWindowOptions {
	title: string;
	edit: ListEdit;
	/** How many of the column's values were too many to list. */
	left: number;
	/** What writes the list, or null when it can't be written, which has been said: the window then stays. */
	save(edit: ListEdit): (() => void) | null;
}

export class SelectWindow extends Modal {
	private kind: SelectKind;
	private readonly values: EditedValue[];
	/** The values whose color is typed, not one of Obsidian's eight. */
	private readonly typed = new Set<EditedValue>();
	private rows: Row[] = [];
	private listEl!: HTMLElement;
	private add!: ButtonComponent;
	/** Whether OK was pressed: only then is an empty name a problem to show, not one being typed again. */
	private tried = false;

	constructor(
		app: App,
		private readonly options: SelectWindowOptions,
	) {
		super(app);
		this.kind = options.edit.kind;
		this.values = options.edit.values.map((each) => ({ ...each }));
		for (const value of this.values) if (!named(value.color)) this.typed.add(value);
		if (!this.values.length) this.values.push(newValue([]));
	}

	onOpen(): void {
		const { contentEl, modalEl } = this;
		modalEl.addClass('selectable-tables-select-window');
		this.setTitle(this.options.title);
		new Setting(contentEl)
			.setName('Type')
			.setDesc('Whether a cell holds one value, or several with commas between them.')
			.addDropdown((dropdown) =>
				dropdown
					.addOptions({ select: 'Single-select', multiselect: 'Multi-select' })
					.setValue(this.kind)
					.onChange((kind) => {
						this.kind = kind as SelectKind;
					}),
			);
		const { left } = this.options;
		new Setting(contentEl)
			.setName('Values')
			.setDesc(
				`Renaming a value changes the cells that hold it. Removing one leaves their text, shown in gray.${left ? ` This column holds ${left} more ${left === 1 ? 'value' : 'values'} than fit here, also shown in gray.` : ''}`,
			);
		this.listEl = contentEl.createDiv({ cls: 'selectable-tables-values' });
		this.add = new ButtonComponent(contentEl.createDiv({ cls: 'selectable-tables-values-add' })).setButtonText('Add value').onClick(() => {
			this.values.push(newValue(this.values));
			this.draw();
			this.rows[this.rows.length - 1]!.name.inputEl.focus();
		});
		const buttons = modalEl.createDiv({ cls: 'modal-button-container' });
		new ButtonComponent(buttons).setButtonText('OK').setCta().onClick(() => this.save());
		new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => this.close());
		this.draw();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private save(): void {
		this.tried = true;
		this.check();
		const wrong = this.values.findIndex((_, index) => problemWith(this.values, index) !== null);
		if (wrong >= 0) {
			const { name, color } = this.rows[wrong]!;
			(problemWith(this.values, wrong) === 'color' ? color : name).inputEl.focus();
			return;
		}
		const write = this.options.save({ kind: this.kind, values: this.values });
		if (!write) return;
		// The window gives the note back its selection as it closes, so the write comes after.
		this.close();
		write();
	}

	/** Draws every value's row again: after one was added, moved or taken out. */
	private draw(): void {
		this.listEl.empty();
		this.rows = this.values.map((value, index) => this.row(value, index));
		this.check();
	}

	private row(value: EditedValue, index: number): Row {
		const el = this.listEl.createDiv({ cls: 'selectable-tables-value' });
		const line = el.createDiv({ cls: 'selectable-tables-value-line' });
		const swatch = line.createEl('button', { cls: ['clickable-icon', 'selectable-tables-swatch'], attr: { type: 'button' } });
		swatch.addEventListener('click', () => this.pickColor(value, swatch));
		const field = (label: string, text: string, changed: (text: string) => void) => {
			const input = new TextComponent(line).setValue(text).onChange((next) => {
				changed(next);
				this.check();
			});
			input.inputEl.setAttribute('aria-label', label);
			// Enter is OK, as in Obsidian's own windows, but not the one that ends an input method's word.
			input.inputEl.addEventListener('keydown', (event) => {
				if (event.key !== 'Enter' || event.isComposing) return;
				event.preventDefault();
				this.save();
			});
			return input;
		};
		const name = field('Value', value.value, (text) => (value.value = text));
		const color = field('Color name or hex value', value.color, (text) => {
			value.color = text;
			value.own = true;
		});
		color.inputEl.addClass('selectable-tables-value-color');
		color.inputEl.toggle(this.typed.has(value));
		const button = (icon: string, label: string, run: () => void) => {
			const made = new ExtraButtonComponent(line).setIcon(icon).setTooltip(label).onClick(run);
			// Reached with Tab too, and pressed with Enter or the space bar.
			made.extraSettingsEl.setAttrs({ tabindex: '0', role: 'button' });
			made.extraSettingsEl.addEventListener('keydown', (event) => {
				if (event.key !== 'Enter' && event.key !== ' ') return;
				event.preventDefault();
				if (!made.disabled) run();
			});
			return made;
		};
		const up = button('lucide-arrow-up', 'Move up', () => this.move(index, -1)).setDisabled(index === 0);
		const down = button('lucide-arrow-down', 'Move down', () => this.move(index, 1)).setDisabled(index === this.values.length - 1);
		const remove = button('lucide-trash-2', 'Remove', () => {
			this.values.splice(index, 1);
			this.draw();
			// The keyboard goes to the row that took its place, or the last one, or Add value.
			const next = this.rows[Math.min(index, this.rows.length - 1)];
			(next ? next.remove.extraSettingsEl : this.add.buttonEl).focus();
		});
		return { el, name, color, swatch, up, down, remove, problem: el.createDiv({ cls: 'selectable-tables-value-problem', attr: { role: 'alert' } }) };
	}

	/** Moves a value a place up or down, the keyboard staying on its button, or the other at the list's end. */
	private move(index: number, by: -1 | 1): void {
		const [value] = this.values.splice(index, 1);
		this.values.splice(index + by, 0, value!);
		this.draw();
		const { el, up, down } = this.rows[index + by]!;
		const [same, other] = by < 0 ? [up, down] : [down, up];
		(same.disabled ? other : same).extraSettingsEl.focus();
		el.scrollIntoView({ block: 'nearest' });
	}

	/** Obsidian's eight colors in a menu under a value's swatch, and another, which is typed. */
	private pickColor(value: EditedValue, swatch: HTMLElement): void {
		const menu = new Menu();
		const typed = this.typed.has(value);
		const row = () => this.rows[this.values.indexOf(value)];
		for (const color of OBSIDIAN_COLORS) {
			menu.addItem((item) =>
				item
					.setTitle(titled(color))
					.setIcon(swatchIcon(color))
					.setChecked(!typed && value.color === color)
					.onClick(() => {
						value.color = color;
						value.own = true;
						this.typed.delete(value);
						row()?.color.setValue(color).inputEl.hide();
						this.check();
					}),
			);
		}
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle('Other color…')
				.setIcon('lucide-pipette')
				.setChecked(typed)
				.onClick(() => {
					this.typed.add(value);
					const input = row()?.color.inputEl;
					input?.show();
					input?.focus();
					input?.select();
				}),
		);
		const { left, bottom } = swatch.getBoundingClientRect();
		menu.showAtPosition({ x: left, y: bottom }, swatch.doc);
	}

	/** Shows each value's color on its swatch, and what's wrong with it under its row. */
	private check(): void {
		this.rows.forEach(({ name, color, swatch, problem }, index) => {
			const value = this.values[index]!;
			const drawn = colorOf(value.color);
			swatch.setCssProps({ '--selectable-tables-swatch-color': drawn ?? 'transparent' });
			swatch.setAttribute('aria-label', `Color: ${value.color}`);
			const found = problemWith(this.values, index);
			const shown = found === 'empty' && !this.tried ? null : found;
			problem.setText(shown ? PROBLEMS[shown] : '');
			name.inputEl.setAttribute('aria-invalid', String(shown !== null && shown !== 'color'));
			color.inputEl.setAttribute('aria-invalid', String(shown === 'color'));
		});
	}
}
