## What this module is for
The **File editor** lets you read and change the text files, configurations and scripts on your storages, with syntax highlighting. It is reserved for administrators and operators.

## Getting started
There is nothing to configure. The storages offered are the **File manager** ones you have access to: add one there if the list is empty.

## Features
### Opening and creating
- **Open**: pick a storage, browse the folders, then the file.
- **New**: starts an empty file, to be placed with **Save as…**.
- In the File manager, double-clicking a text file opens it here.

### Editing
- Several files open in tabs; a tab shows unsaved changes.
- **Save** (Ctrl+S or Cmd+S), **Reload**, **Format** and **Word wrap**.
- Find and replace, go to line.
- The status bar shows the language, the position and read-only state.

### Protecting your changes
- If the file changed on the storage since you opened it, you choose between **Reload** and **Overwrite**.
- Closing an unsaved tab or window asks for confirmation.

### Widget
A shortcut to the editor.

## Configuration
No fields. Access rights are set on each storage, in the File manager.

## Troubleshooting
| Message | What to do |
| --- | --- |
| File too large | The limit is 5 MB: download it from the File manager. |
| This file is not UTF-8 text | Binary files and other encodings cannot be edited. |
| This storage is read-only | Ask an administrator for write access. |
| Unable to format | Fix the syntax errors first. |
| This file is already open | Close the other tab before saving over it. |
