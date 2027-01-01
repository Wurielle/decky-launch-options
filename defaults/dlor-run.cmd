@echo off
setlocal DisableDelayedExpansion
"%~dp0..\.dlo\python\python.exe" -IB "%~dp0run.py" %*
exit /b %errorlevel%
