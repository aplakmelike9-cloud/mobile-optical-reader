const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET;

/**
 * JWT Bearer Token Doğrulama ve Rol Bazlı Erişim Denetimi (RBAC) Middleware
 */
function authenticateJWT(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: 'Yetkisiz erişim. Geçerli bir JWT Bearer Token gereklidir.',
    });
  }
  const token = authHeader.slice(7).trim();
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      error: 'Oturum süresi dolmuş veya token geçersiz.',
    });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.rol)) {
      return res.status(403).json({
        success: false,
        error: `Bu işlem için yetkiniz yok. Gerekli roller: ${allowedRoles.join(', ')}`,
      });
    }
    return next();
  };
}

module.exports = { authenticateJWT, requireRole };
