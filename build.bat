@echo off
rem Builds dist\PDFMaker\PDFMaker.exe. Needs: pip install -r requirements.txt pyinstaller
rem Optional imports of other installed packages would add ~180 MB the app never loads.
rem Folder build (not --onefile): opens in ~1.5 s instead of ~7 s.
pyinstaller --noconfirm --onedir --windowed --name PDFMaker ^
  --exclude-module numpy --exclude-module PIL._avif --exclude-module PIL.AvifImagePlugin ^
  --exclude-module pyarrow --exclude-module scipy --exclude-module pandas --exclude-module matplotlib ^
  --exclude-module IPython --exclude-module jedi --exclude-module zmq --exclude-module tkinter --exclude-module lxml ^
  app.py || exit /b 1

rem Drop parts the app never uses (~80 MB): software OpenGL, Qt translations,
rem PyMuPDF's AI layout models and its C++ developer files.
set I=dist\PDFMaker\_internal
del /q "%I%\PySide6\opengl32sw.dll"
rmdir /s /q "%I%\PySide6\translations" "%I%\pymupdf\layout" "%I%\pymupdf\mupdf-devel"
