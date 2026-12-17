import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BlockInsertMenu from './BlockInsertMenu';
import { PTX_SNIPPETS } from '../../utils/ptxSnippets';

describe('BlockInsertMenu', () => {
  it('lists every block by name and inserts the one chosen', async () => {
    const onInsert = vi.fn();
    render(<BlockInsertMenu onInsert={onInsert} />);

    await userEvent.click(screen.getByRole('button', { name: /insert block/i }));
    expect(screen.getAllByRole('menuitem')).toHaveLength(PTX_SNIPPETS.length);

    await userEvent.click(screen.getByRole('menuitem', { name: /theorem/i }));
    expect(onInsert).toHaveBeenCalledWith('theorem');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes on Escape and returns focus to the button', async () => {
    render(<BlockInsertMenu onInsert={vi.fn()} />);
    const button = screen.getByRole('button', { name: /insert block/i });
    await userEvent.click(button);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();
  });
});
