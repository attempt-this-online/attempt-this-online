"""Adapt KiCS2 compiler-only OS externals after the native bootstrap."""
from pathlib import Path
import re

def adapt(k):
    def module(n):
        p, = k.rglob('Curry_'+n+'.hs'); return p
    def replace(p, a, b):
        text=p.read_text(); assert text.count(a)==1, (p,a); p.write_text(text.replace(a,b))
    e=module('Environment'); replace(e, 'import Network.BSD              (getHostName)', ''); replace(e,'toCurry getHostName','toCurry (pure "browser" :: IO String)')
    p=module('Process'); s=p.read_text(); s,n=re.subn(r'import System.Process\s*\(system\)', '',s); assert n==1; p.write_text(s)
    replace(p,'import System.Posix.Process (getProcessID)',''); replace(p,'pid <- getProcessID','pid <- (pure 1 :: IO Int)'); replace(p,'instance ConvertCurryHaskell Curry_Prelude.C_Int ExitCode where','system :: String -> IO ExitCode\nsystem cmd = ioError $ userError ("No shell in KiCS2 Worker: " ++ cmd)\n\ninstance ConvertCurryHaskell Curry_Prelude.C_Int ExitCode where')
    replace(module('Directory'),'import System.Time\n',''); t=module('Time'); s=t.read_text().replace('import qualified System.Time        as T','import qualified Data.Time.Clock.POSIX as P'); marker='instance ConvertCurryHaskell C_ClockTime T.ClockTime where'; assert marker in s; t.write_text(s.split(marker)[0]+CLOCK)

CLOCK = 'instance ConvertCurryHaskell C_ClockTime Clock.UTCTime where\n  fromCurry (C_CTime i) = P.posixSecondsToUTCTime (fromInteger (fromCurry i))\n  toCurry t = C_CTime (toCurry (floor (P.utcTimeToPOSIXSeconds t) :: Integer))\ncalendar t = let (year,month,day) = Cal.toGregorian (Clock.utctDay t); s = floor (Clock.utctDayTime t) :: Int in C_CalendarTime (toCurry (fromInteger year::Int)) (toCurry month) (toCurry day) (toCurry (div s 3600)) (toCurry (mod (div s 60) 60)) (toCurry (mod s 60)) (toCurry (0::Int))\nexternal_d_C_getClockTime _ _ = toCurry Clock.getCurrentTime\nexternal_d_C_prim_toCalendarTime c _ _ = fromIO (pure (calendar (fromCurry c)))\nexternal_d_C_prim_toUTCTime c _ _ = calendar (fromCurry c)\nexternal_d_C_prim_toClockTime (C_CalendarTime y m d h n s z) _ _ = toCurry (Clock.UTCTime (Cal.fromGregorian (fromCurry y) (fromCurry m) (fromCurry d)) (Clock.secondsToDiffTime (3600*fromCurry h + 60*fromCurry n + fromCurry s - fromCurry z)))\n'
