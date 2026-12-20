@echo off
start "SplatSpace Backend" powershell -NoExit -Command "cd 'c:\Users\AKSHAR\Desktop\Personal Project\SplatSpace\backend'; .\.venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000 --reload"
start "SplatSpace Frontend" powershell -NoExit -Command "cd 'c:\Users\AKSHAR\Desktop\Personal Project\SplatSpace\frontend'; npm run dev"
