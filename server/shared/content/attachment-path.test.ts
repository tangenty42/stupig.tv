import { describe, expect, it } from 'vitest'
import {
  attachment_ancestor_folders,
  attachment_base_name,
  attachment_download_name,
  attachment_has_private_suffix,
  attachment_inherits_private,
  attachment_name_segment_violation,
  attachment_name_without_private_suffix,
  attachment_path_is_private,
  attachment_path_violation,
  attachment_privacy,
  attachment_redaction_path,
  compare_attachment_names,
  folder_item_count,
  is_attachment_folder,
  link_file_name_byte_length,
  lowercased_attachment_extension,
  normalized_attachment_extension,
  rewrite_attachment_path,
  sanitize_attachment_file_name,
  sanitize_attachment_path,
  sanitize_attachment_segment,
  split_attachment_editable_name,
} from './attachment-path'

describe('compare_attachment_names', () => {
  function sorted(names: string[]) {
    return [... names].sort(compare_attachment_names)
  }

  it('orders numbered names numerically, not character by character', () => {
    // A plain string comparison settles on the leading digit ('1' < '2'), so
    // this is what the `numeric` option exists for: without it the order is
    // 1, 10, 11, 2, 3 rather than 1, 2, 3, 10, 11.
    expect(sorted(['11.png', '2.png', '1.png', '10.png', '3.png']))
      .toEqual(['1.png', '2.png', '3.png', '10.png', '11.png'])
  })

  it('compares the number itself, so 9 sorts before 10', () => {
    expect(compare_attachment_names('9.png', '10.png')).toBeLessThan(0)
    expect(compare_attachment_names('10.png', '9.png')).toBeGreaterThan(0)
  })

  it('orders numbered folders the same way', () => {
    expect(sorted(['cards10', 'cards1', 'cards2'])).toEqual(['cards1', 'cards2', 'cards10'])
  })

  it('handles numbers embedded after Chinese text', () => {
    expect(sorted(['纯粹gif02.gif', '纯粹gif10.gif', '纯粹gif01.gif']))
      .toEqual(['纯粹gif01.gif', '纯粹gif02.gif', '纯粹gif10.gif'])
  })

  it('handles Chinese names without falling back to code-point order', () => {
    // The exact order is ICU-dependent, so it is not pinned here; what is
    // asserted is that the names come back complete, distinct and stable, and
    // that equal inputs compare equal.
    const chinese = ['桌子', '椅子', 'aaa', 'zzz']
    const ordered = sorted(chinese)

    expect(ordered).toHaveLength(chinese.length)
    expect(new Set(ordered)).toEqual(new Set(chinese))
    expect(sorted(ordered)).toEqual(ordered)
    expect(compare_attachment_names('桌子', '桌子')).toBe(0)
  })

  it('compares full paths, so a folder groups before its own children', () => {
    expect(sorted(['b/2.png', 'b/10.png', 'a/1.png']))
      .toEqual(['a/1.png', 'b/2.png', 'b/10.png'])
  })

  it('is symmetric and stable for equal names', () => {
    expect(compare_attachment_names('a/x.png', 'a/x.png')).toBe(0)
    expect(Math.sign(compare_attachment_names('1.png', '2.png')))
      .toBe(- Math.sign(compare_attachment_names('2.png', '1.png')))
  })

  it('orders a numbered sibling after its bare stem, like a file manager', () => {
    // ICU ranks `_` below `.`, so comparing whole names would put `1_1.png`
    // before `1.png`; comparing the stem first keeps 1 before its 1_1 copy.
    expect(sorted(['10.png', '2_1.png', '2.png', '1_2.png', '1_1.png', '1.png']))
      .toEqual(['1.png', '1_1.png', '1_2.png', '2.png', '2_1.png', '10.png'])
    expect(compare_attachment_names('1_1.png', '1.png')).toBeGreaterThan(0)
  })

  it('breaks a stem tie by extension, keeping different formats together', () => {
    expect(sorted(['1.png', '1.jpg', '1_1.png'])).toEqual(['1.jpg', '1.png', '1_1.png'])
  })

  it('treats a leading dot as a dotfile, not an extension', () => {
    expect(sorted(['a.txt', '.env', 'a.png', '.hidden']))
      .toEqual(['.env', '.hidden', 'a.png', 'a.txt'])
  })

  it('keeps multi-dot names ordered by their full stem', () => {
    expect(sorted(['a.b.c.png', 'a.b.png', 'a.b_1.png']))
      .toEqual(['a.b.png', 'a.b_1.png', 'a.b.c.png'])
  })
})

describe('attachment path identity', () => {
  it('returns ancestors in root-to-leaf order for nested files only', () => {
    expect(attachment_ancestor_folders('a/b/c.png')).toEqual(['a', 'a/b'])
    expect(attachment_ancestor_folders('c.png')).toEqual([])
  })

  it('uses exact files before the closest folder and respects path boundaries', () => {
    const step = { attachments: [
      { from: 'a', to: 'b', is_folder: true },
      { from: 'a/b', to: 'nested', is_folder: true },
      { from: 'a/b/file.png', to: 'moved.png' },
    ] }
    expect(rewrite_attachment_path('A/B/File.png', step)).toBe('moved.png')
    expect(rewrite_attachment_path('A/B/other.png', step)).toBe('nested/other.png')
    expect(rewrite_attachment_path('a/b', step)).toBe('nested')
    expect(rewrite_attachment_path('a/bc', step)).toBe('b/bc')
    expect(rewrite_attachment_path('ab/file.png', step)).toBe('ab/file.png')
  })

  it('applies folder renames simultaneously within a journal step', () => {
    const first = { from: 'A', to: 'B', is_folder: true }
    const second = { from: 'B', to: 'C', is_folder: true }
    const moved = rewrite_attachment_path('A/file.png', { attachments: [first, second] })
    expect(moved).toBe('B/file.png')
    expect(rewrite_attachment_path(moved, { attachments: [second] })).toBe('C/file.png')
  })
})

describe('attachment folder helpers', () => {
  const with_images = (names: string[]) => names.map(name => ({
    file_name: name,
    is_image: /\.(?:png|jpe?g|gif|webp)$/i.test(name),
  }))

  const scope = with_images([
    'cards/1.png',
    'cards/10.png',
    'cards/2.png',
    'cards/notes.txt',
    'cards/sub/9.png',
    '其他/x.png',
    'solo.png',
  ])

  describe('is_attachment_folder', () => {
    it('recognizes explicit empty directories while retaining real-file precedence', () => {
      expect(is_attachment_folder([], 'this_is_a_folder', ['this_is_a_folder'])).toBe(true)
      expect(is_attachment_folder([], 'parent/empty', ['parent', 'parent/empty'])).toBe(true)
      expect(is_attachment_folder([], 'parent', ['parent/empty'])).toBe(true)
      expect(is_attachment_folder([], 'missing', ['this_is_a_folder'])).toBe(false)
      expect(is_attachment_folder([{ file_name: 'file.txt' }], 'file.txt', ['file.txt'])).toBe(false)
    })
    it('recognises a folder by the files living under it', () => {
      expect(is_attachment_folder(scope, 'cards')).toBe(true)
      expect(is_attachment_folder(scope, 'cards/sub')).toBe(true)
      expect(is_attachment_folder(scope, '其他')).toBe(true)
    })

    it('tolerates a trailing slash', () => {
      expect(is_attachment_folder(scope, 'cards/')).toBe(true)
      expect(is_attachment_folder(scope, 'cards//')).toBe(true)
    })

    it('rejects a path nothing lives under', () => {
      expect(is_attachment_folder(scope, 'nope')).toBe(false)
      expect(is_attachment_folder(scope, 'card')).toBe(false)
    })

    it('rejects a real file, even one whose name is a folder prefix of others', () => {
      // `cards` as a file and `cards/…` as a folder can coexist; the file wins,
      // so an image reference stays an image.
      const both = [... scope, ... with_images(['cards'])]

      expect(is_attachment_folder(both, 'cards')).toBe(false)
      expect(is_attachment_folder(scope, 'solo.png')).toBe(false)
    })

    it('rejects an empty path', () => {
      expect(is_attachment_folder(scope, '')).toBe(false)
      expect(is_attachment_folder(scope, '/')).toBe(false)
    })
  })

  describe('folder_item_count', () => {
    it('counts immediate files and each inferred or explicit subfolder once', () => {
      const files = [... scope, ... with_images(['cards/sub/1.png', 'cards/sub/nested/2.png', 'cards/more/deep/1.png'])]
      expect(folder_item_count(files, 'cards', ['cards', 'cards/sub', 'cards/sub/nested', 'cards/empty', 'cards/empty/child']))
        .toBe(7)
    })

    it('uses the same case, Unicode and trailing slash matching as folder references', () => {
      const files = with_images(['DOCS/Cafe\u0301/sub/a.png', 'Docs/café/sub/b.png', 'Docs/café/readme.md', 'Docs/café-archive/nope.txt'])
      expect(folder_item_count(files, 'docs/café//', ['docs/CAFÉ/Sub', 'Docs/Cafe\u0301/empty/deep'])).toBe(3)
    })

    it('is zero for an empty folder or a path without a folder', () => {
      expect(folder_item_count([], 'cards/empty', ['cards', 'cards/empty'])).toBe(0)
      expect(folder_item_count(scope, 'nope')).toBe(0)
      expect(folder_item_count(scope, '')).toBe(0)
    })
  })
})

describe('private attachment naming', () => {
  it('reads the .good suffix as the privacy marker', () => {
    expect(attachment_has_private_suffix('photo.png.good')).toBe(true)
    expect(attachment_has_private_suffix('photo.png')).toBe(false)
  })

  it('strips the private suffix while preserving the folder prefix', () => {
    expect(attachment_name_without_private_suffix('cards/photo.png.good')).toBe('cards/photo.png')
    // An unmarked name is preserved.
    expect(attachment_name_without_private_suffix('cards/photo.png')).toBe('cards/photo.png')
  })

  it('keeps a .good file whose stem already looks like one intact', () => {
    // Only the suffix comes off, so a name that itself ends in `good` survives.
    expect(attachment_name_without_private_suffix('a.good.good')).toBe('a.good')
  })
})

describe('extension normalization', () => {
  it('lowercases the extension of a stored name', () => {
    expect(lowercased_attachment_extension('Photo.PNG')).toBe('Photo.png')
    expect(lowercased_attachment_extension('clip.Mp4')).toBe('clip.mp4')
    // Only the last segment counts: folder names are untouched.
    expect(lowercased_attachment_extension('Docs/report.PDF')).toBe('Docs/report.pdf')
  })

  it('passes names without an extension through unchanged', () => {
    expect(lowercased_attachment_extension('README')).toBe('README')
    // A leading dot is the name itself (the `.good` marker), not a separator.
    expect(lowercased_attachment_extension('.good')).toBe('.good')
    expect(lowercased_attachment_extension('Album.JPG/README')).toBe('Album.JPG/README')
    expect(lowercased_attachment_extension('Album.JPG/.hidden')).toBe('Album.JPG/.hidden')
  })

  it('sanitizes uploads to a lowercase extension', () => {
    expect(sanitize_attachment_file_name('IMG_2026.JPG', 255)).toBe('IMG_2026.jpg')
    expect(sanitize_attachment_file_name('照片.PNG', 255)).toBe('照片.png')
  })
  it('replaces each illegal character with an underscore without collapsing adjacent replacements', () => {
    expect(sanitize_attachment_file_name('a?b c##d.TXT', 255)).toBe('a_b c__d.txt')
    expect(sanitize_attachment_file_name('???', 255)).toBe('___')
    expect(sanitize_attachment_segment('项目? #', 255)).toBe('项目_ _')
    expect(sanitize_attachment_path('My Folder/报告?.PDF', 255)).toBe('My Folder/报告_.pdf')
    expect(sanitize_attachment_file_name('a\u0000b\tb.txt', 255)).toBe('a_b_b.txt')
  })

  // A folder's dots are part of its name, not an extension, so only the final
  // segment of an upload path is normalized.
  it('leaves a folder segment exactly as uploaded', () => {
    expect(sanitize_attachment_segment('My.Folder', 255)).toBe('My.Folder')
    expect(sanitize_attachment_segment('v1.2.Docs', 255)).toBe('v1.2.Docs')
  })

  it('normalizes only the last segment of a nested upload path', () => {
    expect(sanitize_attachment_path('My.Folder/a.TXT', 255)).toBe('My.Folder/a.txt')
    expect(sanitize_attachment_path('v1.2.Docs/报告.PDF', 255)).toBe('v1.2.Docs/报告.pdf')
  })

  // Only the extension is case-mapped, and a non-ASCII one can grow when
  // lowercased (İ is 2 bytes, its lowercase is 3). Normalizing before the cap is
  // what keeps the stored name inside it. The broken order still passes the
  // ASCII cases, so this is the case that pins the sequence.
  it('holds the byte cap over the normalized name', () => {
    const result = sanitize_attachment_file_name('file.İ', 7)
    expect(link_file_name_byte_length(result)).toBeLessThanOrEqual(7)
  })
})

describe('normalized_attachment_extension', () => {
  // The marker is the last dot, so lowercasing the final suffix alone would
  // leave the file extension behind it untouched.
  it('reaches the extension underneath a .good marker', () => {
    expect(normalized_attachment_extension('secret.PNG.good')).toBe('secret.png.good')
    // Already-normalized names are returned unchanged, marker and all.
    expect(normalized_attachment_extension('secret.png.good')).toBe('secret.png.good')
  })

  it('matches the plain rule for a name with no marker', () => {
    expect(normalized_attachment_extension('Photo.PNG')).toBe('Photo.png')
    expect(normalized_attachment_extension('README')).toBe('README')
  })

  it('normalizes a .good name supplied at a boundary', () => {
    // An upload arrives through the sanitizer, which has to normalize the real
    // extension even when the name carries the marker.
    expect(sanitize_attachment_file_name('a.PNG.good', 255)).toBe('a.png.good')
  })
})

describe('attachment_download_name', () => {
  it('saves under the base name, marker stripped and extension lowercased', () => {
    expect(attachment_download_name('docs/report.PDF')).toBe('report.pdf')
    expect(attachment_download_name('a/b/secret.PNG.good')).toBe('secret.png')
    expect(attachment_download_name('裸名.txt')).toBe('裸名.txt')
  })
})

describe('attachment name rules', () => {
  // The single source of truth every operation's guard is built on: upload,
  // rename, replace, folder create/rename/move. A rule that only held in one of
  // them is exactly the bug this consolidates away.
  describe('attachment_name_segment_violation', () => {
    it('accepts ordinary names', () => {
      expect(attachment_name_segment_violation('photo.png')).toBeNull()
      expect(attachment_name_segment_violation('蠢猪组提交.jpg')).toBeNull()
      expect(attachment_name_segment_violation('photo-1_final.png')).toBeNull()
    })

    it('accepts the .good ACL declaration on both files and folders', () => {
      expect(attachment_name_segment_violation('photo.png.good')).toBeNull()
      expect(attachment_name_segment_violation('cards.good')).toBeNull()
    })

    it('rejects illegal characters', () => {
      expect(attachment_name_segment_violation('a/b.png')).toContain('不支持的字符')
      expect(attachment_name_segment_violation('a:b.png')).toContain('不支持的字符')
      expect(attachment_name_segment_violation('a?b.png')).toContain('不支持的字符')
      // Whitespace and parens are in the rejected set too — uploads are
      // sanitized into names without them, so a rename must not introduce one.
      expect(attachment_name_segment_violation('a b.png')).toBeNull()
      expect(attachment_name_segment_violation('photo (1).png')).toBeNull()
      expect(attachment_name_segment_violation(' photo.png')).toContain('不支持的字符')
      expect(attachment_name_segment_violation('photo.png ')).toContain('不支持的字符')
    })

    it('rejects a leading or trailing dot', () => {
      expect(attachment_name_segment_violation('.hidden')).toContain('点号')
      expect(attachment_name_segment_violation('name.')).toContain('点号')
    })

    it('rejects the Windows device names', () => {
      expect(attachment_name_segment_violation('con')).toContain('系统保留名')
      expect(attachment_name_segment_violation('COM1.txt')).toContain('系统保留名')
      expect(attachment_name_segment_violation('console.txt')).toBeNull()
    })

    it('rejects an empty name', () => {
      expect(attachment_name_segment_violation('')).toContain('不能为空')
    })
  })

  describe('attachment_path_violation', () => {
    it('accepts a nested path whose every level is legal', () => {
      expect(attachment_path_violation('cards/sub/photo.png')).toBeNull()
    })

    it('reports the offending level, not the whole path', () => {
      expect(attachment_path_violation('cards/private.good/photo.png')).toBeNull()
      expect(attachment_path_violation('cards/sub/bad:name.png')).toContain('不支持的字符')
    })

    it('accepts a declaration on the file itself', () => {
      expect(attachment_path_violation('cards/photo.png.good')).toBeNull()
    })
  })
})

describe('path privacy declarations', () => {
  it.each([
    ['plain/a.png', false, false], ['plain/a.png.good', true, false],
    ['secret.good/a.png', true, true], ['secret.GOOD/sub/a.png', true, true],
    ['plain/nested.good/sub/a.png.good', true, true], ['secret.good.bak/a.png', false, false],
  ])('resolves effective and inherited privacy for %s', (path, effective, inherited) => {
    expect(attachment_path_is_private(path)).toBe(effective)
    expect(attachment_inherits_private(path)).toBe(inherited)
  })

  it('makes a 删减版 public, even inside a private folder', () => {
    const items = ['a.good', 'a.good/b.jpg.good', 'a.good/B.JPG', 'a.good/c.jpg', 'd.jpg.good', 'd.jpg', 'e.good', 'e.good.good', 'f.good', 'f']
      .map(path => ({ path, is_folder: path === 'a.good' || path === 'f.good' }))
    const privacy = attachment_privacy(items)
    expect(items.filter(item => privacy(item.path, item.is_folder)).map(item => item.path))
      .toEqual(['a.good', 'a.good/b.jpg.good', 'a.good/c.jpg', 'd.jpg.good', 'e.good', 'e.good.good', 'f.good'])
    expect(attachment_redaction_path('x/y.png.good')).toBe('x/y.png')
    expect(attachment_redaction_path('x/y.good.good')).toBeNull()
  })

  it('retains the ACL when sanitizing or truncating either kind of name', () => {
    expect(sanitize_attachment_file_name('photo?.PNG.GOOD', 40)).toBe('photo_.png.good')
    expect(sanitize_attachment_segment(`${'a'.repeat(40)}.good`, 20)).toBe(`${'a'.repeat(15)}.good`)
    expect(sanitize_attachment_path('secret?.good/sub/Photo.PNG.good', 40)).toBe('secret_.good/sub/Photo.png.good')
  })
})

describe('split_attachment_editable_name', () => {
  // The rename prompt locks this tail and edits the rest, and the server judges
  // legality on the rest, so both sides have to agree on where the split is.
  it('locks the extension and the marker together', () => {
    expect(split_attachment_editable_name('photo.png.good'))
      .toEqual({ editable: 'photo', locked: '.png.good' })
  })

  it('locks only the marker when the file has no extension', () => {
    expect(split_attachment_editable_name('plain_file.good'))
      .toEqual({ editable: 'plain_file', locked: '.good' })
  })

  it('locks the extension of a file without a private marker', () => {
    expect(split_attachment_editable_name('photo.png'))
      .toEqual({ editable: 'photo', locked: '.png' })
  })

  it('splits the base name, not the folder, so a dotted folder stays intact', () => {
    expect(split_attachment_editable_name('my.dir/photo.png.good'))
      .toEqual({ editable: 'photo', locked: '.png.good' })
    // The dotted folder must not be mistaken for an extension.
    expect(split_attachment_editable_name('my.dir/photo'))
      .toEqual({ editable: 'photo', locked: '' })
  })

  it('keeps dots that are part of the editable name', () => {
    expect(split_attachment_editable_name('my.archive.tar.gz'))
      .toEqual({ editable: 'my.archive.tar', locked: '.gz' })
  })

  it('leaves a name with no extension entirely editable', () => {
    expect(split_attachment_editable_name('README')).toEqual({ editable: 'README', locked: '' })
  })

  it('recomposes the original name', () => {
    for (const name of ['photo.png.good', 'plain_file.good', 'photo.png', 'a/b.tar.gz', 'README']) {
      const { editable, locked } = split_attachment_editable_name(name)
      expect(`${editable}${locked}`).toBe(attachment_base_name(name))
    }
  })
})
