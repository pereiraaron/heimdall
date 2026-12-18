import { Response } from "express";
import { User, UserProjectMembership } from "../models";
import { AuthRequest, MembershipRole, MembershipStatus, canManageRole } from "../types";
import { cleanupOrphanedUser } from "../services/cleanupUserData";
import { parsePagination } from "../utils/pagination";

export const getAllUsers = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const { page, limit, skip, after, includeCount } = parsePagination(req.query);

    const filter = { projectId, status: MembershipStatus.Active };

    // A page of active memberships for this project, with user details
    const [memberships, total] = await Promise.all([
      UserProjectMembership.find(after ? { ...filter, _id: { $gt: after } } : filter)
        .select("userId role joinedAt")
        .populate("userId", "email username createdAt updatedAt")
        .sort({ _id: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      includeCount ? UserProjectMembership.countDocuments(filter) : Promise.resolve(undefined),
    ]);

    const nextCursor =
      memberships.length === limit ? String(memberships[memberships.length - 1]._id) : null;

    // Transform to user-centric response with membership info
    const users = memberships.map((m) => ({
      ...((m.userId as any) || {}),
      role: m.role,
      membershipId: m._id,
      joinedAt: m.joinedAt,
    }));

    res.status(200).json({ users, page, limit, total, nextCursor });
  } catch (error) {
    res.status(500).json({ message: "Error fetching users" });
  }
};

export const getUserById = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const userId = req.params.id;

    // Find membership for this user in this project
    const membership = await UserProjectMembership.findOne({
      userId,
      projectId,
      status: MembershipStatus.Active,
    })
      .populate("userId", "email username createdAt updatedAt")
      .lean();

    if (!membership) {
      res.status(404).json({ message: "User not found in this project" });
      return;
    }

    const user = {
      ...((membership.userId as any) || {}),
      role: membership.role,
      membershipId: membership._id,
      joinedAt: membership.joinedAt,
      metadata: membership.metadata,
    };

    res.status(200).json(user);
  } catch (error) {
    res.status(500).json({ message: "Error fetching user" });
  }
};

export const updateUserById = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const userId = req.params.id;
    const { email, username } = req.body;

    // A user record is shared by every project, and social login matches
    // accounts by email. A project-scoped Admin must not be able to rewrite
    // it, or they could take over the user's account in other projects.
    if (email !== undefined) {
      res.status(400).json({ message: "Email cannot be changed through this endpoint" });
      return;
    }

    // Verify user is a member of this project
    const membership = await UserProjectMembership.findOne({
      userId,
      projectId,
      status: MembershipStatus.Active,
    })
      .select("role")
      .lean();

    if (!membership) {
      res.status(404).json({ message: "User not found in this project" });
      return;
    }

    // Update user details (not role - that's done via membership endpoint)
    const updateData: Record<string, string> = {};
    if (typeof username === "string" && username) updateData.username = username;

    const updatedUser = await User.findByIdAndUpdate(userId, updateData, {
      new: true,
      runValidators: true,
    }).lean();

    res.status(200).json({
      message: "User updated",
      user: {
        ...updatedUser,
        role: membership.role,
      },
    });
  } catch (error) {
    res.status(500).json({ message: "Error updating user" });
  }
};

export const deleteUserById = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const actorRole = req.user?.role as MembershipRole;
    const userId = req.params.id;

    const membership = await UserProjectMembership.findOne({ userId, projectId })
      .select("role")
      .lean();

    if (!membership) {
      res.status(404).json({ message: "User not found in this project" });
      return;
    }

    // Same rules as removeMember: the Owner can't be removed, and an actor can
    // only remove roles below their own.
    if (membership.role === MembershipRole.Owner) {
      res.status(403).json({ message: "Cannot remove the owner" });
      return;
    }
    if (!canManageRole(actorRole, membership.role as MembershipRole)) {
      res.status(403).json({ message: "Cannot remove a member with equal or higher role" });
      return;
    }

    await UserProjectMembership.deleteOne({ _id: membership._id });
    await cleanupOrphanedUser(userId);

    res.status(200).json({ message: "User removed from project successfully" });
  } catch (error) {
    res.status(500).json({ message: "Error removing user" });
  }
};
