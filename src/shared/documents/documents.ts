export const DOCUMENT_PACKAGES = ['pypdf>=6,<7', 'pypdfium2>=4.30,<6', 'python-docx>=1.2,<2', 'python-pptx>=1.0.2,<2', 'openpyxl>=3.1.5,<4', 'reportlab>=4.4,<5', 'defusedxml>=0.7.1,<1'] as const;
export interface DocumentText { text: string; totalCharacters: number; nextOffset: number | null; warnings: string[]; }
