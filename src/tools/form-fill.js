// Fill Forms' field matching and filling, shared by the panel and the benchmark. `lib` is
// pdf-lib's module.

// Fields whose names differ only in case, spaces, dots, dashes or underscores share one answer.
export const fieldKey = (name) => name.toLowerCase().replace(/[\s_.-]/g, "");

// A form that already carries a signature value. Editing would invalidate it.
export const signedForm = (lib, form) => form.getFields().some((f) => f instanceof lib.PDFSignature && f.acroField.getValue());

// The text fields a person can fill: editable, not a password and not a signature line.
export const fillableFields = (lib, form) =>
  form.getFields().filter((f) => f instanceof lib.PDFTextField && !f.isReadOnly() && !f.isPassword() &&
    !/signature|signedby/i.test(f.getName()));

// A filled copy: each [field name, answer] the person checked. Other fields stay as they are.
export async function fillForm(lib, bytes, answers) {
  const pdf = await lib.PDFDocument.load(bytes);
  for (const [name, value] of answers) pdf.getForm().getTextField(name).setText(value);
  return pdf.save();
}
